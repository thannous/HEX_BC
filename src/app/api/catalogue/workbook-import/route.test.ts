import Ajv from "ajv";

import openapi from "../../../../../openapi.json";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));

import { POST } from "@/app/api/catalogue/workbook-import/route";
import {
  COSTING_WORKBOOK_FORMAT,
  COSTING_WORKBOOK_IMPORT_INCOMPLETE,
  COSTING_WORKBOOK_MAX_BODY_BYTES,
  COSTING_WORKBOOK_SUPPLY_TYPE_UNKNOWN,
  type CostingWorkbookImportIncompleteDetails,
  type CostingWorkbookImportReport,
} from "@/lib/catalogue/costing-workbook-contract";
import { PRODUCT_WRITE_REFUSAL } from "@/lib/catalogue/product-writes";
import { createFakeSupabase, fakeMembership, type FakeRow, type FakeRpcHandler } from "@/lib/material-requests/server.test-utils";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Failure modes of the costing workbook import (TI-690, lot 1), written before the code. Companies, suppliers,
 * articles and references are invented, in the shape of the workbook's « All_data » sheet.
 *  1. Rights: a member who may not add articles (viewer, director) previews or imports; an engineer, who may,
 *     is refused.
 *  2. The preview writes something.
 *  3. A draft loses what the workbook says (reliability, supply type, category, unit, price in cents), is not a
 *     draft, or is marked as created from a material request.
 *  4. An article already in the catalogue (same reference in another case, or under an earlier import's
 *     « DB_<sheet>__ » prefix; draft, validated or archived) is created again or modified.
 *  5. A second run of the same workbook creates anything.
 *  6. The supply type comes from another company, is created, or a missing code is not counted.
 *  7. A supplier, a supplier reference or a price is read or written: they come with purchasing (lot 2), with
 *     dated prices. The report does not count the supplier references the new articles carry.
 *  8. Scope: the catalogue or the supply types are read across every company of the member.
 *  9. A sheet of another shape is written anyway instead of a 422 with the reader's sentence; a body outside the
 *     contract, or too large, reaches the database.
 * 10. A refused chunk: the import goes on, or stops without saying what the earlier chunks created; an article
 *     added meanwhile answers a bare conflict; a re-run does not complete the rest.
 * 11. More than one chunk of rows is sent in one statement, or a chunk boundary loses or repeats an article.
 * 12. The report carries every issue of a long sheet.
 * 13. (TI-711) A supply type chosen in the screen is ignored, replaces the type of another code, is accepted
 *     although it belongs to another company, or the preview does not list the company's types to choose from.
 * 14. (TI-711) An article the catalogue already holds with another reference price or unit is modified, or the
 *     preview does not say the gap; an empty workbook price, a defaulted unit or a unit read in the designation is
 *     reported as a gap.
 * 15. (TI-711) The drafts do not carry the import they come from (nothing to validate together or to undo), an
 *     import is opened for a preview or for nothing to create, or a refused opening still writes drafts.
 * 16. (TI-711) The supply type the office gave to the articles of given rows is ignored, or does not come before
 *     the family's.
 * 17. The main confirmation is written in another company than the one previewed although the screen names the
 *     previewed one; or a page opened before that check, which names none, is refused.
 * 18. An article imported from the workbook whose reference the office changed since is proposed again as a new
 *     draft: the draft does not keep the workbook's own code, or the comparison ignores it.
 * 19. (any list of articles) A list without « Matériau » nor « Type_ligne » is refused; its drafts get a family the
 *     file does not give (« divers » by default, « tube » by a first word) instead of the one the office matches
 *     its family text to, or lose the price read from the file; a reference that starts with « DB_…__ » is taken
 *     for the article the catalogue holds under the rest of it.
 * 20. (review) The costing workbook sent with its « Type_ligne » header renamed is read as a list: its notes and the
 *     twins of an earlier import become drafts.
 * 21. (lot 9) The preview does not say which article a row recognised by the code it was imported under (rather
 *     than by its reference) stands for; or it names another company's; or it lists every row found by its
 *     reference, thousands on a re-run of the workbook.
 * 22. (lot 9) A body that says the sheet has the costing workbook's layout is read as a list when its « Type_ligne »
 *     is missing; a body without that field, or that says « list », is read otherwise than before.
 * 23. (kits, lot 0) A draft loses the laying values the workbook gives (h MO per unit, K FO, K MO), or gets one it does
 *     not give; its « Type MO » is matched to a role that is not one of the member's active roles of the company, or
 *     to one of several it could name; a code that names no single role is imported without a word.
 */

const TENANT = "10000000-0000-4000-8000-000000000001";
const OTHER_TENANT = "10000000-0000-4000-8000-000000000002";
const ADMIN = "20000000-0000-4000-8000-000000000001";
const ENGINEER = "20000000-0000-4000-8000-000000000002";
const VIEWER = "20000000-0000-4000-8000-000000000003";
const DIRECTOR = "20000000-0000-4000-8000-000000000004";
const ALPHA = "40000000-0000-4000-8000-000000000001";
const BATCH = "b0000000-0000-4000-8000-000000000001";
const PLAIN = "90000000-0000-4000-8000-000000000001";
const PREFIXED = "90000000-0000-4000-8000-000000000002";
const ARCHIVED = "90000000-0000-4000-8000-000000000003";
const FOREIGN_PRODUCT = "90000000-0000-4000-8000-000000000009";

const SUPPLY_KINDS = ["tube", "raccord", "vanne", "robinetterie", "support", "calorifuge", "divers"] as const;
const supplyTypeId = (tenant: string, code: string) =>
  `a${tenant === TENANT ? "0" : "9"}000000-0000-4000-8000-00000000000${SUPPLY_KINDS.indexOf(code as never) + 1}`;
const supplyTypes = (tenant: string, codes: readonly string[] = SUPPLY_KINDS) =>
  codes.map((code) => ({ id: supplyTypeId(tenant, code), tenant_id: tenant, code, name: code }));

const HEADERS = [
  "Fiabilité (/10)", "ID", "Matériau", "Dimension", "Caractéristique", "Précision", "norme", "Unité", "PR. FO",
  "Type FO", "F1_nom", "F1_ref", "F1_URL", "F2_nom", "F2_ref", "F2_URL", "F3_nom", "F3_ref", "F3_URL", "Type_ligne",
];
type Cell = string | number | null;
const row = (values: Record<string, Cell>): Cell[] => HEADERS.map((header) => (header in values ? values[header] : null));
const article = (values: Record<string, Cell>) => row({ "Type_ligne": "Art", "Unité": "U", ...values });

/** The sheet of most tests: a section, three articles already in the catalogue, four new ones, a bad row. */
const SHEET: Cell[][] = [
  HEADERS,
  row({ "Type_ligne": "Rub", "Caractéristique": "Tuyauterie inox" }),
  article({ "ID": "Tub.X4so.20", "Caractéristique": "Tube", "Matériau": "Inox 304L soudé", "Type FO": "I4L", "F1_nom": "Fournisseur Alpha", "F1_ref": "A-1" }),
  article({ "ID": "Cou.X4so.20", "Caractéristique": "Coude 90°", "Matériau": "Inox 304L soudé", "Type FO": "I4L" }),
  article({ "ID": "bri.x.50", "Caractéristique": "Bride plate", "Matériau": "Inox 304L soudé", "Type FO": "I4L" }),
  article({
    "ID": "Tub.X4so.25", "Fiabilité (/10)": 8, "Caractéristique": "Tube", "Matériau": "Inox 304L soudé", "Dimension": "DN25",
    "norme": "EN 10217-7", "Unité": "ml", "PR. FO": 12.59, "Type FO": "I4L",
    "F1_nom": "Fournisseur Alpha", "F1_ref": "015053", "F1_URL": "https://fournisseur.example/015053",
    "F2_nom": "Modèle régression", "F2_ref": "MR-1",
  }),
  article({
    "ID": "Van.X.50", "Fiabilité (/10)": 6, "Caractéristique": "Vanne à boisseau sphérique", "Matériau": "Robinetterie",
    "Dimension": "DN50", "PR. FO": "45,10", "Type FO": "ROB",
    "F1_nom": "Fournisseur Alpha", "F1_ref": "NB-50", "F2_nom": "Fournisseur Gamma", "F2_ref": "G-50",
    "F3_nom": "Modèle régression", "F3_ref": "MR-2",
  }),
  article({
    "ID": "Coq.K.25", "Caractéristique": "Coquille porteuse", "Matériau": "Kooltherm", "Dimension": "DN25", "Unité": "ml",
    "Type FO": "CAL", "F1_nom": "Fournisseur Alpha", "F1_ref": "AF-1", "F2_nom": "Fournisseur Delta", "F2_ref": "DN-1",
  }),
  article({
    "ID": "Div.1", "Fiabilité (/10)": 3, "Caractéristique": "Vase expansion à membrane", "Matériau": "Divers", "Unité": "",
    "F1_nom": "Fournisseur Alpha", "F1_ref": "VX-1", "F3_nom": "fournisseur alpha", "F3_ref": "VX-2",
  }),
  article({ "ID": "", "Caractéristique": "Coude sans référence" }),
];

const SHEET_REPORT: Omit<CostingWorkbookImportReport, "confirmed"> = {
  articles: 7,
  new_articles: 4,
  already_in_catalogue: 3,
  without_supply_type: 0,
  // As the reader keeps them for the four new articles (2 + 3 + 2 + 2); the tube already present has one more.
  supplier_references_not_imported: 9,
  issues: [
    { row: 9, reference: "Div.1", message: "Unité absente : « u » retenue." },
    { row: 10, reference: null, message: "Ligne sans référence (colonne ID) : ignorée." },
  ],
  issue_count: 2,
  sections: 1,
};

function existingProduct(id: string, extra: FakeRow): FakeRow {
  return {
    id, tenant_id: TENANT, reference: null, designation: "Article fictif", category: null, product_type: null,
    material: null, grade: null, dimensions: null, standard: null, unit: "u", unit_price_cents: 700, is_active: true,
    catalogue_status: "validated", supply_type_id: null, reliability_score: null, created_from_material_request: false,
    created_by: null, created_at: "2026-10-01T09:00:00.000Z", updated_at: "2026-10-01T09:00:00.000Z", ...extra,
  };
}

const EXISTING_PRODUCTS = (): FakeRow[] => [
  existingProduct(PLAIN, { reference: "Tub.X4so.20", designation: "Tube inox 304L DN20" }),
  existingProduct(PREFIXED, { reference: "DB_I4Lsoude__Cou.X4so.20", designation: "Coude inox DN20", catalogue_status: "draft", reliability_score: 4 }),
  existingProduct(ARCHIVED, { reference: "Bri.X.50", designation: "Bride plate DN50", is_active: false }),
  existingProduct(FOREIGN_PRODUCT, { tenant_id: OTHER_TENANT, reference: "Van.X.50", designation: "Vanne d'ailleurs" }),
];

type Role = "admin" | "engineer" | "viewer" | "director";

function seed(
  actor: string,
  role: Role,
  overrides: {
    supplyTypes?: FakeRow[];
    products?: FakeRow[];
    refuseInsert?: Parameters<typeof createFakeSupabase>[0]["refuseInsert"];
    startImport?: FakeRpcHandler;
  } = {},
) {
  const fake = createFakeSupabase({
    userId: actor,
    refuseInsert: overrides.refuseInsert,
    // The database opens the import (pgTAP proves its rights): here it only answers its identifier.
    rpc: { start_workbook_article_import: overrides.startImport ?? (() => ({ data: BATCH })) },
    tables: {
      tenant_memberships: [fakeMembership(actor, TENANT, role)],
      supply_types: [...(overrides.supplyTypes ?? supplyTypes(TENANT)), ...supplyTypes(OTHER_TENANT)],
      // A supplier the workbook names: still nothing is written for it.
      suppliers: [{ id: ALPHA, tenant_id: TENANT, name: "Fournisseur Alpha", is_active: true }],
      products: [...EXISTING_PRODUCTS(), ...(overrides.products ?? [])],
      supplier_catalog_items: [],
      supplier_pricebook: [],
    },
  });
  vi.mocked(createSupabaseServerClient).mockResolvedValue(fake.supabase as never);
  return fake;
}

type Answer = {
  status: number;
  data?: CostingWorkbookImportReport;
  error?: { code: string; message: string; details?: unknown };
};

async function send(body: unknown, init: { raw?: string } = {}): Promise<Answer> {
  const response = await POST(new Request("http://localhost/api/catalogue/workbook-import", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: init.raw ?? JSON.stringify(body),
  }));
  const payload = (await response.json()) as { data?: CostingWorkbookImportReport; error?: Answer["error"] };
  return { status: response.status, data: payload.data, error: payload.error };
}

const importSheet = (rows: unknown, confirm: boolean) => send({ rows, confirm });

const SEEDED_IDS = new Set([PLAIN, PREFIXED, ARCHIVED, FOREIGN_PRODUCT]);
const draftsOf = (fake: ReturnType<typeof seed>) =>
  new Map(fake.tables.products.filter((entry) => !SEEDED_IDS.has(String(entry.id))).map((entry) => [entry.reference, entry]));

function generatedSheet(count: number) {
  return [
    HEADERS,
    ...Array.from({ length: count }, (_, index) => article({
      "ID": `Gen.${index + 1}`, "Caractéristique": "Coude 90°", "Matériau": "Inox 316L serti", "Type FO": "I6L",
      "PR. FO": index + 1, "F1_nom": "Fournisseur Alpha", "F1_ref": `ALPHA-${index + 1}`,
    })),
  ];
}

const productInsertsOf = (fake: ReturnType<typeof seed>) =>
  fake.writes.filter((write) => write.table === "products" && write.operation === "insert");

describe("POST /api/catalogue/workbook-import", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("creates only the selected workbook rows in one isolated draft batch", async () => {
    const fake = seed(ADMIN, "admin");
    const answer = await send({ rows: SHEET, confirm: true, selected_rows: [6, 8], expected_tenant_id: TENANT });
    expect(answer.status).toBe(200);
    expect(answer.data).toMatchObject({ new_articles: 2, already_in_catalogue: 3, import_batch_id: BATCH });
    expect([...draftsOf(fake).values()].map(({ reference, import_batch_id }) => [reference, import_batch_id]))
      .toEqual([[SHEET[5][1], BATCH], [SHEET[7][1], BATCH]]);
  });

  it("rejects selection confirmation across an enterprise change", async () => {
    const fake = seed(ADMIN, "admin");
    const preview = await importSheet(SHEET, false);
    expect(preview.data?.review_tenant_id).toBe(TENANT);
    const answer = await send({ rows: SHEET, confirm: true, selected_rows: [6], expected_tenant_id: OTHER_TENANT });
    expect(answer.status).toBe(409);
    expect(fake.writes).toEqual([]);
  });

  it("refuses any confirmation that names another company than the active one, and accepts one that names none (17)", async () => {
    const fake = seed(ADMIN, "admin");
    // The whole import, previewed in another company: nothing is written here.
    const elsewhere = await send({ rows: SHEET, confirm: true, expected_tenant_id: OTHER_TENANT });
    expect(elsewhere.status).toBe(409);
    expect(elsewhere.error?.message).toBe("L’entreprise active a changé depuis l’aperçu. Actualisez le classeur avant de confirmer.");
    expect(fake.writes).toEqual([]);
    expect(fake.rpcCalls).toEqual([]);
    // A selection still has to name the company it was previewed in.
    expect((await send({ rows: SHEET, confirm: true, selected_rows: [6] })).status).toBe(409);
    expect(fake.writes).toEqual([]);
    // The preview is not bound: it answers the company to name at the confirmation.
    expect((await send({ rows: SHEET, confirm: false, expected_tenant_id: OTHER_TENANT })).data?.review_tenant_id).toBe(TENANT);

    // A page opened before this check names no company on the whole import: it keeps working.
    expect((await send({ rows: SHEET, confirm: true })).data).toMatchObject({ new_articles: 4, import_batch_id: BATCH });
    const again = seed(ADMIN, "admin");
    expect((await send({ rows: SHEET, confirm: true, expected_tenant_id: TENANT })).data).toMatchObject({ new_articles: 4 });
    expect(draftsOf(again).size).toBe(4);
  });

  it("recognises an imported article whose reference changed since, by the workbook's own code (18)", async () => {
    const RENAMED = "90000000-0000-4000-8000-000000000004";
    const RENAMED_ARCHIVED = "90000000-0000-4000-8000-000000000005";
    const fake = seed(ADMIN, "admin", { products: [
      // Imported as « Tub.X4so.25 », then given the company's format; compared as the reader compares references.
      existingProduct(RENAMED, {
        reference: "TUB-I4L-DN25", workbook_source_reference: " tub.x4so.25 ", designation: "Tube inox 304L DN25",
        unit: "ml", unit_price_cents: 1100, import_batch_id: BATCH,
      }),
      // Renamed, then archived: still not an article to create again.
      existingProduct(RENAMED_ARCHIVED, {
        reference: "VAN-DN50", workbook_source_reference: "DB_Robinetterie__Van.X.50", is_active: false,
      }),
    ] });

    const preview = await importSheet(SHEET, false);
    expect(preview.data).toMatchObject({ articles: 7, new_articles: 2, already_in_catalogue: 5 });
    expect(preview.data?.proposed_articles?.map(({ row }) => row)).toEqual([8, 9]);
    // The gaps are said against the renamed articles (14): 12,59 in the workbook, 11,00 in the catalogue.
    expect(preview.data?.catalogue_differences).toEqual([
      { row: 6, product_id: RENAMED, unit_price_cents: 1100, unit: "ml", is_active: true },
      { row: 7, product_id: RENAMED_ARCHIVED, unit_price_cents: 700, unit: "u", is_active: false },
    ]);

    // The rows found by their imported code name the article they fall on, and say so (21).
    // Only they are listed: the three found by their reference are counted (already_in_catalogue).
    expect(preview.data?.catalogue_matches).toEqual([
      { row: 6, product_id: RENAMED, matched_by: "imported_code", reference: "TUB-I4L-DN25", designation: "Tube inox 304L DN25" },
      { row: 7, product_id: RENAMED_ARCHIVED, matched_by: "imported_code", reference: "VAN-DN50", designation: "Article fictif" },
    ]);

    const answer = await importSheet(SHEET, true);
    expect(answer.data).toMatchObject({ new_articles: 2, already_in_catalogue: 5 });
    expect(answer.data?.catalogue_matches).toBeUndefined();
    expect([...draftsOf(fake).keys()].filter((reference) => reference !== "TUB-I4L-DN25" && reference !== "VAN-DN50"))
      .toEqual(["Coq.K.25", "Div.1"]);
    expect(fake.writes.every((write) => write.operation === "insert")).toBe(true);
  });

  it.each([["read first", 0], ["read last", 1]])(
    "compares a workbook row to the article whose reference it is, %s, before one only imported under that code (18)",
    async (_order, position) => {
      const OWN = "90000000-0000-4000-8000-000000000006";
      const RENAMED = "90000000-0000-4000-8000-000000000007";
      const products = [existingProduct(RENAMED, {
        reference: "TUB-I4L-DN25", workbook_source_reference: "Tub.X4so.25", unit: "ml", unit_price_cents: 1100,
      })];
      products.splice(position, 0, existingProduct(OWN, { reference: "tub.x4so.25", unit: "ml", unit_price_cents: 900 }));
      seed(ADMIN, "admin", { products });

      const preview = await importSheet(SHEET, false);

      expect(preview.data).toMatchObject({ new_articles: 3, already_in_catalogue: 4 });
      expect(preview.data?.catalogue_differences).toEqual([
        { row: 6, product_id: OWN, unit_price_cents: 900, unit: "ml", is_active: true },
      ]);
      // The row is the article whose reference it is: nothing to say of an imported code.
      expect(preview.data?.catalogue_matches).toEqual([]);
    },
  );

  it("keeps the workbook's own code on every draft, so that a later change of reference does not lose it (18)", async () => {
    const fake = seed(ADMIN, "admin");
    await importSheet(SHEET, true);
    expect([...draftsOf(fake).values()].map(({ reference, workbook_source_reference }) => [reference, workbook_source_reference]))
      .toEqual(["Tub.X4so.25", "Van.X.50", "Coq.K.25", "Div.1"].map((reference) => [reference, reference]));

    // The office gives a draft the company's format: the same workbook still creates nothing.
    const tube = fake.tables.products.find((entry) => entry.reference === "Tub.X4so.25");
    if (!tube) throw new Error("Draft not created.");
    tube.reference = "TUB-I4L-DN25";
    const again = await importSheet(SHEET, true);
    expect(again.data).toMatchObject({ new_articles: 0, already_in_catalogue: 7, import_batch_id: null });
  });

  it("rejects the whole selection when a line is already in the catalogue", async () => {
    const fake = seed(ADMIN, "admin");
    const answer = await send({ rows: SHEET, confirm: true, selected_rows: [3, 6], expected_tenant_id: TENANT });
    expect(answer.status).toBe(409);
    expect(fake.writes).toEqual([]);
  });

  it("conforms to the published report schema in preview, confirmation and an empty confirmation", async () => {
    seed(ADMIN, "admin");
    const validate = new Ajv().compile(openapi.components.schemas.ApiCostingWorkbookImportReport);
    for (const confirm of [false, true, true]) {
      const answer = await importSheet(SHEET, confirm);
      expect(answer.status).toBe(200);
      expect(validate({ ok: true, data: answer.data }), JSON.stringify(validate.errors)).toBe(true);
    }
  });

  it("previews the import with its counts and writes nothing (2, 7, 8)", async () => {
    const fake = seed(ADMIN, "admin");

    const answer = await importSheet(SHEET, false);

    expect(answer.status).toBe(200);
    expect(answer.data).toEqual({
      confirmed: false,
      review_tenant_id: TENANT,
      ...SHEET_REPORT,
      proposed_articles: [6, 7, 8, 9].map((row) => ({ row, without_supply_type: false })),
      // The company's own types, by name, for the screen's choice (13).
      supply_types: [...SUPPLY_KINDS].sort().map((code) => ({ id: supplyTypeId(TENANT, code), code, name: code })),
      // The three articles already held give no price, and the catalogue's unit: no gap (14).
      catalogue_differences: [],
      // The three articles already held are recognised by their reference: counted, not listed (21).
      catalogue_matches: [],
    });
    expect(fake.writes).toEqual([]);
  });

  it("keeps two tube families independent through preview and confirmation", async () => {
    const fake = seed(ADMIN, "admin");
    const rows = [
      ["ID", "Caractéristique", "Matériau", "Type FO", "Type_ligne"],
      ["TUBE-4", "Tube", "Inox", "I4L", "Art"],
      ["TUBE-6", "Tube", "Inox", "I6L", "Art"],
    ];
    const supply_type_families = [{ family_code: "I4L", supply_type_id: supplyTypeId(TENANT, "support") }];
    const preview = await send({ rows, confirm: false, supply_type_families });
    expect(preview.data).toMatchObject({ new_articles: 2, without_supply_type: 0 });
    expect(fake.writes).toEqual([]);
    expect((await send({ rows, confirm: true, supply_type_families })).status).toBe(200);
    expect(draftsOf(fake).get("TUBE-4")?.supply_type_id).toBe(supplyTypeId(TENANT, "support"));
    expect(draftsOf(fake).get("TUBE-6")?.supply_type_id).toBe(supplyTypeId(TENANT, "tube"));
  });

  it("gives a code the supply type chosen in the screen, and refuses one of another company (13)", async () => {
    const fake = seed(ADMIN, "admin", { supplyTypes: supplyTypes(TENANT, ["tube", "raccord", "vanne", "robinetterie", "support"]) });
    const chosen = { calorifuge: supplyTypeId(TENANT, "support"), vanne: supplyTypeId(TENANT, "robinetterie") };

    const preview = await send({ rows: SHEET, confirm: false, supply_types: chosen });
    expect(preview.data).toMatchObject({ new_articles: 4, without_supply_type: 1 });
    expect(preview.data?.proposed_articles).toEqual([
      { row: 6, without_supply_type: false }, { row: 7, without_supply_type: false },
      { row: 8, without_supply_type: false }, { row: 9, without_supply_type: true },
    ]);

    const answer = await send({ rows: SHEET, confirm: true, supply_types: chosen });
    expect(answer.status).toBe(200);
    const drafts = draftsOf(fake);
    expect(drafts.get("Coq.K.25")?.supply_type_id).toBe(supplyTypeId(TENANT, "support"));
    // A chosen type replaces the company's own with the code; a code without choice keeps its own.
    expect(drafts.get("Van.X.50")?.supply_type_id).toBe(supplyTypeId(TENANT, "robinetterie"));
    expect(drafts.get("Tub.X4so.25")?.supply_type_id).toBe(supplyTypeId(TENANT, "tube"));
    expect(drafts.get("Div.1")?.supply_type_id).toBeNull();

    const foreign = seed(ADMIN, "admin");
    const refused = await send({ rows: SHEET, confirm: true, supply_types: { tube: supplyTypeId(OTHER_TENANT, "tube") } });
    expect(refused.status).toBe(422);
    expect(refused.error?.code).toBe(COSTING_WORKBOOK_SUPPLY_TYPE_UNKNOWN);
    expect(foreign.writes).toEqual([]);
    expect((await send({ rows: SHEET, confirm: false, supply_types: { autre: supplyTypeId(TENANT, "tube") } })).status).toBe(400);
  });

  it("opens an import for drafts to create only, under the file's name, and writes nothing when it is refused (15)", async () => {
    const fake = seed(ADMIN, "admin");
    await importSheet(SHEET, false);
    expect(fake.rpcCalls).toEqual([]);

    await send({ rows: SHEET, confirm: true, source_name: "bible-chiffrage.xlsm" });
    expect(fake.rpcArgs).toEqual([{
      name: "start_workbook_article_import",
      args: { p_tenant_id: TENANT, p_source_name: "bible-chiffrage.xlsm" },
    }]);
    // The same workbook again creates nothing: no import to open, none answered.
    const again = await importSheet(SHEET, true);
    expect(again.data).toMatchObject({ new_articles: 0, import_batch_id: null });
    expect(fake.rpcCalls).toHaveLength(1);

    const refused = seed(ENGINEER, "engineer", {
      startImport: () => ({ data: null, error: { code: "42501", message: "CATALOGUE_IMPORT_EDITORS_ONLY" } }),
    });
    const answer = await importSheet(SHEET, true);
    expect(answer.status).toBe(403);
    expect(answer.error?.message).toContain("Vérifiez l’entreprise sélectionnée et vos droits");
    expect(refused.rpcArgs[0].args).toMatchObject({ p_tenant_id: TENANT });
    expect(refused.writes).toEqual([]);
  });

  it("gives the articles of given rows their own supply type, before the family's (16)", async () => {
    const fake = seed(ADMIN, "admin");
    const rows = [{ row: 9, supply_type_id: supplyTypeId(TENANT, "robinetterie") }, { row: 6, supply_type_id: supplyTypeId(TENANT, "raccord") }];

    const answer = await send({ rows: SHEET, confirm: true, supply_types: { tube: supplyTypeId(TENANT, "support") }, supply_type_rows: rows });
    expect(answer.status).toBe(200);
    const drafts = draftsOf(fake);
    expect(drafts.get("Div.1")?.supply_type_id).toBe(supplyTypeId(TENANT, "robinetterie"));
    // The row's own choice comes before the one made for its family.
    expect(drafts.get("Tub.X4so.25")?.supply_type_id).toBe(supplyTypeId(TENANT, "raccord"));
    expect(drafts.get("Coq.K.25")?.supply_type_id).toBe(supplyTypeId(TENANT, "calorifuge"));

    const foreign = seed(ADMIN, "admin");
    const refused = await send({ rows: SHEET, confirm: true, supply_type_rows: [{ row: 9, supply_type_id: supplyTypeId(OTHER_TENANT, "divers") }] });
    expect(refused.status).toBe(422);
    expect(foreign.writes).toEqual([]);
  });

  it("lists the articles already held whose price or unit differs, and leaves them unchanged (14)", async () => {
    const fake = seed(ADMIN, "admin");
    const sheet = [
      HEADERS,
      // Another price than the catalogue's 7,00 €, in its own unit.
      article({ "ID": "Tub.X4so.20", "Caractéristique": "Tube", "Matériau": "Inox 304L soudé", "Type FO": "I4L", "PR. FO": 8.4 }),
      // The same price in another unit; the archived twin is named as archived.
      article({ "ID": "Bri.X.50", "Caractéristique": "Bride plate", "Matériau": "Inox 304L soudé", "Unité": "ml", "PR. FO": 7 }),
      // No price and no unit in the workbook, only one read at the end of its designation: nothing to compare.
      article({ "ID": "Cou.X4so.20", "Caractéristique": "Coude 90° (ml)", "Matériau": "Inox 304L soudé", "Unité": "" }),
    ];

    const preview = await importSheet(sheet, false);
    expect(preview.data).toMatchObject({ new_articles: 0, already_in_catalogue: 3 });
    expect(preview.data?.catalogue_differences).toEqual([
      { row: 2, product_id: PLAIN, unit_price_cents: 700, unit: "u", is_active: true },
      { row: 3, product_id: ARCHIVED, unit_price_cents: 700, unit: "u", is_active: false },
    ]);

    const before = structuredClone(fake.tables.products);
    const confirmed = await importSheet(sheet, true);
    expect(confirmed.data?.catalogue_differences).toBeUndefined();
    expect(fake.tables.products).toEqual(before);
    expect(fake.writes).toEqual([]);
  });

  it("creates the new articles as drafts with the workbook's values, and nothing of their suppliers (3, 6, 7)", async () => {
    const fake = seed(ADMIN, "admin");

    const answer = await importSheet(SHEET, true);

    expect(answer.status).toBe(200);
    expect(answer.data).toEqual({ confirmed: true, ...SHEET_REPORT, import_batch_id: BATCH });
    const drafts = draftsOf(fake);
    expect([...drafts.keys()]).toEqual(["Tub.X4so.25", "Van.X.50", "Coq.K.25", "Div.1"]);
    // Every draft carries the import opened for it (15).
    const common = {
      tenant_id: TENANT, catalogue_status: "draft", is_active: true, created_from_material_request: false, created_by: ADMIN,
      import_batch_id: BATCH,
    };
    expect(drafts.get("Tub.X4so.25")).toMatchObject({
      ...common, designation: "Tube — Inox 304L soudé DN25", product_type: "Tube", material: "Inox 304L soudé",
      grade: "304L", dimensions: "DN25", standard: "EN 10217-7", unit: "ml",
      unit_price_cents: 1259, reliability_score: 8, supply_type_id: supplyTypeId(TENANT, "tube"),
    });
    expect(drafts.get("Van.X.50")).toMatchObject({
      ...common, designation: "Vanne à boisseau sphérique DN50", unit: "u",
      unit_price_cents: 4510, reliability_score: 6, supply_type_id: supplyTypeId(TENANT, "vanne"),
    });
    expect(drafts.get("Coq.K.25")).toMatchObject({
      ...common, unit: "ml", unit_price_cents: 0, reliability_score: null,
      supply_type_id: supplyTypeId(TENANT, "calorifuge"),
    });
    expect(drafts.get("Div.1")).toMatchObject({
      ...common, designation: "Vase expansion à membrane", unit: "u", reliability_score: 3,
      supply_type_id: supplyTypeId(TENANT, "divers"),
    });

    // The import is opened, then one statement of drafts; no supplier, supplier reference, price or supply type
    // is read or written.
    expect(fake.events).toEqual(["rpc start_workbook_article_import", "insert products"]);
    expect(fake.reads.filter((table) => table.startsWith("supplier"))).toEqual([]);
    expect([fake.tables.supplier_catalog_items, fake.tables.supplier_pricebook]).toEqual([[], []]);
  });

  it("gives the drafts their laying values and the member's own labour role their Type MO names, and says the others (23)", async () => {
    const MONTEUR = "50000000-0000-4000-8000-000000000001";
    const laborRoles: FakeRow[] = [
      { id: MONTEUR, tenant_id: TENANT, user_id: ADMIN, name: "Monteur", is_active: true, position: 1, hourly_rate_cents: 5000 },
      // « SOU » abbreviates both: no choice is made for the office.
      { id: "50000000-0000-4000-8000-000000000002", tenant_id: TENANT, user_id: ADMIN, name: "Soudeur", is_active: true, position: 2, hourly_rate_cents: 5500 },
      { id: "50000000-0000-4000-8000-000000000003", tenant_id: TENANT, user_id: ADMIN, name: "Sous-traitant", is_active: true, position: 3, hourly_rate_cents: 6000 },
      // Not the member's roles: an archived one, a colleague's, another company's.
      { id: "50000000-0000-4000-8000-000000000004", tenant_id: TENANT, user_id: ADMIN, name: "Plombier", is_active: false, position: 4, hourly_rate_cents: 4500 },
      { id: "50000000-0000-4000-8000-000000000005", tenant_id: TENANT, user_id: ENGINEER, name: "Calorifugeur", is_active: true, position: 1, hourly_rate_cents: 4000 },
      { id: "50000000-0000-4000-8000-000000000006", tenant_id: OTHER_TENANT, user_id: ADMIN, name: "Électricien", is_active: true, position: 1, hourly_rate_cents: 4000 },
    ];
    const fake = seed(ADMIN, "admin");
    fake.tables.labor_roles = laborRoles;
    const headers = ["ID", "Caractéristique", "Unité", "h MO", "Type MO", "K FO", "K MO", "Type_ligne"];
    const line = (values: Record<string, Cell>) => headers.map((header) => (header in values ? values[header] : null));
    const sheet = [
      headers,
      line({ "Type_ligne": "Art", "ID": "Lab.1", "Caractéristique": "Coude", "Unité": "u", "h MO": 0.0125, "Type MO": "MON", "K FO": 1.1, "K MO": 1.2 }),
      line({ "Type_ligne": "Art", "ID": "Lab.2", "Caractéristique": "Té", "Unité": "u", "h MO": 0.3, "Type MO": "SOU" }),
      line({ "Type_ligne": "Art", "ID": "Lab.3", "Caractéristique": "Manchon", "Unité": "u", "Type MO": "PLB" }),
      line({ "Type_ligne": "Art", "ID": "Lab.4", "Caractéristique": "Coquille", "Unité": "ml", "Type MO": "CAL" }),
      line({ "Type_ligne": "Art", "ID": "Lab.5", "Caractéristique": "Bouchon", "Unité": "u", "Type MO": "ELE" }),
      line({ "Type_ligne": "Art", "ID": "Lab.6", "Caractéristique": "Purgeur", "Unité": "u" }),
    ];

    const preview = await importSheet(sheet, false);
    const unmatched = (row: number, reference: string, code: string) => ({
      row, reference, message: `Type MO « ${code} » ne désigne pas un seul de vos rôles de main-d’œuvre : article importé sans rôle.`,
    });
    const expected = [unmatched(3, "Lab.2", "SOU"), unmatched(4, "Lab.3", "PLB"), unmatched(5, "Lab.4", "CAL"), unmatched(6, "Lab.5", "ELE")];
    expect(preview.data).toMatchObject({ issues: expected, issue_count: 4 });

    const answer = await importSheet(sheet, true);
    expect(answer.data).toMatchObject({ confirmed: true, new_articles: 6, issues: expected, issue_count: 4 });
    const drafts = draftsOf(fake);
    const laying = (reference: string) => {
      const { labor_hours_per_unit, labor_role_id, default_k_fo, default_k_mo } = drafts.get(reference) ?? {};
      return { labor_hours_per_unit, labor_role_id, default_k_fo, default_k_mo };
    };
    expect(laying("Lab.1")).toEqual({ labor_hours_per_unit: 0.0125, labor_role_id: MONTEUR, default_k_fo: 1.1, default_k_mo: 1.2 });
    expect(laying("Lab.2")).toEqual({ labor_hours_per_unit: 0.3, labor_role_id: null, default_k_fo: null, default_k_mo: null });
    for (const reference of ["Lab.3", "Lab.4", "Lab.5", "Lab.6"]) {
      expect(laying(reference)).toEqual({ labor_hours_per_unit: null, labor_role_id: null, default_k_fo: null, default_k_mo: null });
    }
  });

  it("skips an article already in the catalogue, whatever its status or prefix, and leaves it unchanged (4, 8)", async () => {
    const fake = seed(ADMIN, "admin");

    await importSheet(SHEET, true);

    expect(fake.tables.products.filter((entry) => SEEDED_IDS.has(String(entry.id)))).toEqual(EXISTING_PRODUCTS());
    expect(fake.writes.every((write) => write.operation === "insert")).toBe(true);
    // The valve of another company does not hide the company's own new valve.
    expect(draftsOf(fake).get("Van.X.50")).toMatchObject({ tenant_id: TENANT });
  });

  it("imports a list of articles with its prices, and the family the office matches its family text to (19)", async () => {
    // The company has a « divers » and a « tube » family: neither is given to a list's article by default.
    const fake = seed(ADMIN, "admin");
    const rows = [
      ["Tarif fictif 2026"],
      ["ID", "Caractéristique", "Unité", "PR. FO", "Type FO"],
      ["PL-01", "Mitigeur lavabo", "u", "89,90 €", "Plomberie"],
      ["PL-03", "Tube PER 16", "ml", "1 045,00 €", "Tubes"],
      ["CV-01", "Bouche d’extraction", "U", 24, null],
      [null, "Total", null, 1158.9, null],
    ];
    const supply_type_families = [{ family_code: "Plomberie", supply_type_id: supplyTypeId(TENANT, "robinetterie") }];

    const preview = await send({ rows, confirm: false, supply_type_families });
    expect(preview.status).toBe(200);
    expect(preview.data).toMatchObject({
      articles: 3, new_articles: 3, already_in_catalogue: 0, without_supply_type: 2, sections: 0,
      proposed_articles: [
        { row: 3, without_supply_type: false }, { row: 4, without_supply_type: true }, { row: 5, without_supply_type: true },
      ],
      issues: [{ row: 6, reference: null, message: "Ligne sans référence : ignorée." }],
    });
    expect(fake.writes).toEqual([]);

    expect((await send({ rows, confirm: true, supply_type_families })).status).toBe(200);
    const drafts = draftsOf(fake);
    expect([...drafts.keys()]).toEqual(["PL-01", "PL-03", "CV-01"]);
    expect(drafts.get("PL-01")).toMatchObject({
      designation: "Mitigeur lavabo", unit: "u", unit_price_cents: 8990, supply_type_id: supplyTypeId(TENANT, "robinetterie"),
      catalogue_status: "draft", workbook_source_reference: "PL-01", material: null,
    });
    expect(drafts.get("PL-03")).toMatchObject({ unit: "ml", unit_price_cents: 104500, supply_type_id: null });
    expect(drafts.get("CV-01")).toMatchObject({ unit: "u", unit_price_cents: 2400, supply_type_id: null });
  });

  it("refuses the costing workbook without its « Type_ligne » header, and writes nothing (20)", async () => {
    const fake = seed(ADMIN, "admin");
    const renamed = SHEET.map((cells, index) => (index === 0 ? cells.map((cell) => (cell === "Type_ligne" ? "Type ligne" : cell)) : cells));

    const answer = await importSheet(renamed, true);

    expect(answer.status).toBe(422);
    expect(answer.error).toMatchObject({
      code: COSTING_WORKBOOK_FORMAT,
      message: "Ces lignes ont la forme du classeur de chiffrage, mais leur colonne « Type_ligne » n’a pas été reconnue : nommez-la « Type_ligne ».",
    });
    expect(fake.writes).toEqual([]);
  });

  describe("the sheet's layout the screen read (22)", () => {
    // A cut-down costing workbook: two of its own headers (« PR. FO », « Type FO »), below the rows' own signature
    // of three, and no « Type_ligne ». Read as a list, its section row would become an article.
    const CUT_DOWN: Cell[][] = [
      ["ID", "Caractéristique", "Unité", "PR. FO", "Type FO"],
      ["R.1", "Tuyauterie inox", null, null, null],
      ["Tub.N.40", "Tube inox DN40", "ml", 21, "I4L"],
    ];

    it("reads the rows as before when the body does not say it, or says « list »", async () => {
      for (const layout of [undefined, "list"] as const) {
        const fake = seed(ADMIN, "admin");
        const answer = await send({ rows: CUT_DOWN, confirm: true, ...(layout ? { layout } : {}) });
        expect(answer.status).toBe(200);
        expect(answer.data).toMatchObject({ articles: 2, new_articles: 2, sections: 0 });
        // The section title is a draft, as before the field: only « costing » refuses such a sheet.
        expect([...draftsOf(fake).keys()]).toEqual(["R.1", "Tub.N.40"]);
      }
    });

    it("refuses, as the screen does, a sheet said to have the costing layout without « Type_ligne », and writes nothing", async () => {
      const fake = seed(ADMIN, "admin");

      for (const confirm of [false, true]) {
        const answer = await send({ rows: CUT_DOWN, confirm, layout: "costing" });
        expect(answer.status).toBe(422);
        expect(answer.error).toMatchObject({
          code: COSTING_WORKBOOK_FORMAT,
          message: "Ces lignes ont la forme du classeur de chiffrage, mais leur colonne « Type_ligne » n’a pas été reconnue : nommez-la « Type_ligne ».",
        });
      }
      expect(fake.writes).toEqual([]);
      expect(fake.rpcCalls).toEqual([]);
    });

    it("reads the costing workbook with its « Type_ligne » the same with or without the field", async () => {
      seed(ADMIN, "admin");
      const without = await importSheet(SHEET, false);
      seed(ADMIN, "admin");
      const withLayout = await send({ rows: SHEET, confirm: false, layout: "costing" });
      expect(withLayout.status).toBe(200);
      expect(withLayout.data).toEqual(without.data);
    });

    it("never reads as a list, for « list », a sheet the rows themselves show to be the costing workbook (20)", async () => {
      const fake = seed(ADMIN, "admin");
      const renamed = SHEET.map((cells, index) => (index === 0 ? cells.map((cell) => (cell === "Type_ligne" ? "Type ligne" : cell)) : cells));
      const answer = await send({ rows: renamed, confirm: true, layout: "list" });
      expect(answer.status).toBe(422);
      expect(answer.error?.code).toBe(COSTING_WORKBOOK_FORMAT);
      expect(fake.writes).toEqual([]);
    });

    it("refuses any other layout before reading anything", async () => {
      const fake = seed(ADMIN, "admin");
      expect((await send({ rows: SHEET, confirm: false, layout: "workbook" })).status).toBe(400);
      expect(fake.writes).toEqual([]);
    });
  });

  it("compares a list's references as they are written, without the earlier import's prefix (19)", async () => {
    // The catalogue holds « Tub.X4so.20 » and « DB_I4Lsoude__Cou.X4so.20 ».
    const list = [
      ["ID", "Caractéristique", "Unité"],
      ["DB_Tarif__Tub.X4so.20", "Un autre article", "u"],
      ["Cou.X4so.20", "Coude d’une autre liste", "u"],
      ["tub.x4so.20", "Le tube du catalogue", "ml"],
    ];
    seed(ADMIN, "admin");
    expect((await importSheet(list, false)).data).toMatchObject({
      new_articles: 2, already_in_catalogue: 1, proposed_articles: [{ row: 2 }, { row: 3 }],
    });
    // The same rows in the costing workbook's layout: both prefixed references are the catalogue's articles.
    seed(ADMIN, "admin");
    const original = [[...list[0], "Type_ligne"], ...list.slice(1).map((cells) => [...cells, "Art"])];
    expect((await importSheet(original, false)).data).toMatchObject({ new_articles: 0, already_in_catalogue: 2 });
  });

  it("creates nothing when the same workbook is imported again (5)", async () => {
    const fake = seed(ADMIN, "admin");
    await importSheet(SHEET, true);
    const writes = fake.writes.length;

    const again = await importSheet(SHEET, true);

    expect(again.status).toBe(200);
    expect(again.data).toEqual({
      ...SHEET_REPORT, confirmed: true, new_articles: 0, already_in_catalogue: 7, supplier_references_not_imported: 0,
      import_batch_id: null,
    });
    expect(fake.writes).toHaveLength(writes);
  });

  it("leaves a draft without supply type when the company has none with its code, and counts it (6)", async () => {
    const fake = seed(ADMIN, "admin", { supplyTypes: supplyTypes(TENANT, ["tube", "raccord", "vanne", "robinetterie", "support"]) });

    const answer = await importSheet(SHEET, true);

    expect(answer.data).toMatchObject({ new_articles: 4, without_supply_type: 2 });
    const drafts = draftsOf(fake);
    expect([drafts.get("Coq.K.25")?.supply_type_id, drafts.get("Div.1")?.supply_type_id]).toEqual([null, null]);
    expect(fake.tables.supply_types).toHaveLength(5 + SUPPLY_KINDS.length);
  });

  it("lets an engineer import, as the author of the drafts (1)", async () => {
    const fake = seed(ENGINEER, "engineer");

    const answer = await importSheet(SHEET, true);

    expect(answer.status).toBe(200);
    expect([...draftsOf(fake).values()].map((entry) => entry.created_by)).toEqual([ENGINEER, ENGINEER, ENGINEER, ENGINEER]);
  });

  it.each([
    ["viewer", false, VIEWER],
    ["viewer", true, VIEWER],
    ["director", true, DIRECTOR],
  ] as const)("refuses a %s, who may not add articles (confirm: %s), and writes nothing (1)", async (role, confirm, actor) => {
    const fake = seed(actor, role);

    const answer = await importSheet(SHEET, confirm);

    expect(answer.status).toBe(403);
    expect(answer.error?.message).toBe(PRODUCT_WRITE_REFUSAL);
    expect(fake.writes).toEqual([]);
  });

  it("refuses a sheet of another shape with the reader's sentence, and writes nothing (9)", async () => {
    const fake = seed(ADMIN, "admin");

    const answer = await importSheet([["Référence", "Désignation", "Prix"], ["A", "B", 1]], true);

    expect(answer.status).toBe(422);
    expect(answer.error).toMatchObject({
      code: COSTING_WORKBOOK_FORMAT,
      message: "Aucune colonne de référence (« ID ») ni de désignation (« Caractéristique ») n’a été reconnue dans les lignes envoyées.",
    });
    expect(fake.writes).toEqual([]);
  });

  it.each([
    ["no row", { rows: [], confirm: true }],
    ["no confirmation", { rows: SHEET }],
    ["a confirmation that is not a boolean", { rows: SHEET, confirm: "oui" }],
    ["a key outside the contract", { rows: SHEET, confirm: true, tenant_id: TENANT }],
    ["a cell that is an object", { rows: [[{ formula: "=A1" }]], confirm: true }],
    ["a row of more than 60 cells", { rows: [Array.from({ length: 61 }, () => null)], confirm: true }],
  ])("answers 400 to a body with %s, before any read (9)", async (_label, body) => {
    const fake = seed(ADMIN, "admin");

    const answer = await send(body);

    expect(answer.status).toBe(400);
    expect(fake.reads).toEqual([]);
  });

  it("answers 400 to a body that is not JSON, and 413 to one above the limit, before any read (9)", async () => {
    const fake = seed(ADMIN, "admin");

    expect((await send(null, { raw: "{\"rows\": [" })).status).toBe(400);
    const tooLarge = await send(null, { raw: " ".repeat(COSTING_WORKBOOK_MAX_BODY_BYTES + 1) });
    expect(tooLarge.status).toBe(413);
    expect(fake.reads).toEqual([]);
  });

  it("writes 1,001 drafts in chunks of 500, one statement each (11)", async () => {
    const plannedTenants = new Set<unknown>();
    const fake = seed(ADMIN, "admin", {
      refuseInsert: (table, values) => {
        if (table === "products" && Array.isArray(values)) {
          values.forEach((row: FakeRow) => plannedTenants.add(row.tenant_id));
        }
        return false;
      },
    });

    const answer = await importSheet(generatedSheet(1001), true);

    expect(answer.data).toMatchObject({ confirmed: true, articles: 1001, new_articles: 1001, supplier_references_not_imported: 1001 });
    expect(productInsertsOf(fake).map((write) => write.ids.length)).toEqual([500, 500, 1]);
    expect(plannedTenants).toEqual(new Set([TENANT]));
    // One import for the three statements: its drafts are validated or undone together.
    expect(fake.events).toEqual(["rpc start_workbook_article_import", "insert products", "insert products", "insert products"]);
    expect(new Set(fake.tables.products.filter((entry) => !SEEDED_IDS.has(String(entry.id))).map((entry) => entry.import_batch_id))).toEqual(new Set([BATCH]));
    const drafts = draftsOf(fake);
    expect(drafts.size).toBe(1001);
    expect([1, 500, 501, 1000, 1001].map((index) => drafts.get(`Gen.${index}`)?.unit_price_cents)).toEqual(
      [100, 50000, 50100, 100000, 100100],
    );
  });

  it("stops at a refused chunk, says what the earlier chunks created, and a re-run creates the rest (10)", async () => {
    let productInserts = 0;
    const fake = seed(ADMIN, "admin", {
      refuseInsert: (table) => table === "products" && ++productInserts === 2 ? "chunk refused" : false,
    });

    const stopped = await importSheet(generatedSheet(1001), true);

    expect(stopped.status).toBe(400);
    expect(stopped.error?.code).toBe(COSTING_WORKBOOK_IMPORT_INCOMPLETE);
    expect(stopped.error?.message).toBe(
      `L’import s’est arrêté : ${(500).toLocaleString("fr-FR")} brouillons créés sur ${(1001).toLocaleString("fr-FR")}. `
      + "Relancez l’import du même classeur : il ne crée que les articles qui manquent encore au catalogue.",
    );
    expect((stopped.error?.details as CostingWorkbookImportIncompleteDetails).report).toMatchObject({
      confirmed: true, articles: 1001, new_articles: 500, already_in_catalogue: 0, supplier_references_not_imported: 500,
    });
    // The refused chunk wrote nothing; the third was never sent.
    expect([draftsOf(fake).size, productInserts]).toEqual([500, 2]);

    const rerun = await importSheet(generatedSheet(1001), true);

    expect(rerun.data).toMatchObject({ new_articles: 501, already_in_catalogue: 500 });
    expect(draftsOf(fake).size).toBe(1001);
  });

  it.each([1, 2])("explains the undo that refuses chunk %i and stops further writes", async (refusedChunk) => {
    let chunks = 0;
    const fake = seed(ADMIN, "admin", {
      refuseInsert: (table) => table === "products" && ++chunks === refusedChunk
        ? { code: "23514", message: "PRODUCT_IMPORT_BATCH_INVALID" }
        : false,
    });

    const stopped = await importSheet(generatedSheet(1001), true);

    expect(stopped.status).toBe(409);
    expect(stopped.error?.message).toContain("Terminez toute annulation en cours avant de relancer l’import du classeur.");
    expect(chunks).toBe(refusedChunk);
    expect(draftsOf(fake).size).toBe((refusedChunk - 1) * 500);
    if (refusedChunk === 2) {
      expect(stopped.error?.code).toBe(COSTING_WORKBOOK_IMPORT_INCOMPLETE);
      expect((stopped.error?.details as CostingWorkbookImportIncompleteDetails).report.new_articles).toBe(500);
    }
  });

  it.each([
    {
      code: "23503",
      message: 'insert or update on table "products" violates foreign key constraint "products_import_batch_fkey"',
      expected: "le lot et les articles ne sont pas rattachés à la même entreprise",
    },
    { code: "42501", message: "Tenant access denied.", expected: "l’entreprise prévue n’est plus accessible" },
  ])("explains the tenant refusal $code and leaves no drafts", async ({ code, message, expected }) => {
    const fake = seed(ADMIN, "admin", {
      refuseInsert: (table) => table === "products" ? { code, message } : false,
    });

    const stopped = await importSheet(SHEET, true);

    expect(stopped.status).toBe(409);
    expect(stopped.error?.message).toContain(expected);
    expect(draftsOf(fake).size).toBe(0);
  });

  it("says so when an article of the workbook was added meanwhile, and a re-run skips it (10)", async () => {
    let tables: Record<string, FakeRow[]> | null = null;
    const fake = seed(ADMIN, "admin", {
      // Another member adds one of the new references between the import's read and its write.
      refuseInsert: (table) => {
        if (table === "products" && tables && !tables.products.some((entry) => entry.id === "concurrent")) {
          tables.products.push(existingProduct("concurrent", { reference: "TUB.X4SO.25" }));
        }
        return false;
      },
    });
    tables = fake.tables;

    const answer = await importSheet(SHEET, true);

    expect(answer.status).toBe(409);
    expect(answer.error?.message).toBe(
      "Un article de ce classeur vient d’être ajouté au catalogue : relancez l’import, il ignore les articles déjà présents.",
    );
    expect(fake.tables.products.filter((entry) => entry.tenant_id === TENANT)).toHaveLength(4);

    const rerun = await importSheet(SHEET, true);

    expect(rerun.data).toMatchObject({ new_articles: 3, already_in_catalogue: 4 });
  });

  it("answers the database's refusal when the first chunk fails, with nothing created (10)", async () => {
    const fake = seed(ADMIN, "admin", { refuseInsert: (table) => table === "products" ? "chunk refused" : false });

    const answer = await importSheet(SHEET, true);

    expect(answer.status).toBe(400);
    expect(answer.error?.code).not.toBe(COSTING_WORKBOOK_IMPORT_INCOMPLETE);
    expect(draftsOf(fake).size).toBe(0);
  });

  it("reports the first 100 issues in sheet order, and counts them all (12)", async () => {
    seed(ADMIN, "admin");
    const rows = [HEADERS, ...Array.from({ length: 150 }, (_, index) => article({ "ID": `Sans.${index + 1}`, "Caractéristique": "" }))];

    const answer = await importSheet(rows, false);

    expect(answer.data?.issue_count).toBe(150);
    expect(answer.data?.issues).toHaveLength(100);
    expect([answer.data?.issues[0], answer.data?.issues[99]]).toEqual([
      { row: 2, reference: "Sans.1", message: "Ligne sans caractéristique : ignorée." },
      { row: 101, reference: "Sans.100", message: "Ligne sans caractéristique : ignorée." },
    ]);
  });
});
