import { createHash } from "node:crypto";
import { createClient, type User } from "@supabase/supabase-js";
import { Workbook } from "exceljs";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, expect, it, vi } from "vitest";

import { getEstimateVersionDetails } from "@/lib/estimates/version-read-server";
import { internalError, mapSupabaseError, unprocessableEntity } from "@/lib/http/api-response";
import { INCOMPLETE_QUOTES_HEADER, optionIds, sectionIds, type Inventory } from "@/lib/profile-export/selection";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  SENT_ENGINE_1_LINE, SENT_ENGINE_1_VERSION, SENT_ESTIMATE_IDS, SENT_ESTIMATE_PROJECT,
  SENT_ESTIMATE_LIVE_HT_CENTS, TODAY_LABOR_ROLE,
} from "@/test/fixtures/sent-estimate";
import type { Database } from "@/types/database";
import { POST } from "./route";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));
vi.mock("@/lib/estimates/version-read-server", () => ({ getEstimateVersionDetails: vi.fn() }));
vi.mock("@/lib/takeoff/feature-flags", () => ({ isTakeoffEnabled: async () => true }));
const pdf = vi.hoisted(() => vi.fn());
vi.mock("@/lib/estimates/pdf-generator", () => ({ readNativeEstimatePdf: pdf }));

const userId = SENT_ESTIMATE_IDS.user;
const tenantId = SENT_ESTIMATE_IDS.tenant;
const base = "https://example.test";
const version = { ...SENT_ENGINE_1_VERSION, status: "draft", estimate_projects: SENT_ESTIMATE_PROJECT };
const identity = { userId, tenantId, role: "engineer" };
/** Two current drafts of engine 3, as the profile lists them: the lines of the second are the test's. */
const drafts = [1, 2].map(n => ({
  ...version, id: `b1000000-0000-4000-8000-00000000000${n}`, project_id: `b2000000-0000-4000-8000-00000000000${n}`,
  calc_engine_version: 3, margin_multiplier: 1, margin_bp: 0, sale_coefficient_fo: 1.2, sale_coefficient_mo: 1.2,
  rounding_step_cents: 1, contractor_role: "principal",
  estimate_projects: { ...SENT_ESTIMATE_PROJECT, id: `b2000000-0000-4000-8000-00000000000${n}`,
    name: `Affaire ${n}`, estimate_reference: `FICT_D2600${n}` },
}));
const priced = { ...SENT_ENGINE_1_LINE, version_id: drafts[0].id, unit_code: "u", h_mo_per_unit: 1 };
/** « Ajouter une ligne » leaves it so until the member fills it in: priced, without a unit. */
const blank = { ...priced, id: "b3000000-0000-4000-8000-000000000002", version_id: drafts[1].id, title: "Nouvelle ligne",
  quantity: 1, unit_price_ht_cents: 0, h_mo_per_unit: 0, labor_role_id: null, unit_code: null };
const fixture = { id: "p", reference: "T1", designation: "=1+2", unit_price_cents: 0, reference_price_validation_id: null };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getEstimateVersionDetails).mockResolvedValue({
    version, items: [SENT_ENGINE_1_LINE], labor_roles: [TODAY_LABOR_ROLE], margin_tiers: [], is_labor_split_enabled: false,
  } as never);
});

// Actual PostgREST builder and RLS-scoped requests, with an in-memory transport and no server.
function setup(tables: Record<string, unknown[]> = {}, role = "engineer", revision = version.content_revision) {
  const reads: URL[] = [];
  const client = createClient<Database>(base, "fixture", {
    auth: { persistSession: false },
    global: { fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const table = url.pathname.split("/").at(-1)!;
      if (table === "tenant_memberships") return Response.json([{ tenant_id: tenantId, user_id: userId, role, tenants: { name: "Démo" } }]);
      reads.push(url);
      if (table === "read_order_template_bank") {
        return Response.json({ tenantId, revision: 1, tenantName: "Démo", hydro: false, bank: null });
      }
      if (init?.method !== "GET") throw new Error("Écriture inattendue");
      if (table === "profiles") return Response.json({ full_name: "Camille", work_email: "travail@example.test", login: "EXCLUDED" });
      if (table === "estimate_versions" && url.searchParams.has("id")) {
        const known = drafts.find(draft => url.searchParams.get("id") === "eq." + draft.id) ?? version;
        return Response.json({ ...known, content_revision: revision });
      }
      const data = (tables[table] ?? []).filter(row => table !== "read_estimate_version_items" ||
        (row as typeof blank).version_id === url.searchParams.get("p_version_id"));
      return Response.json(data, { headers: { "content-range": "0-" + (data.length - 1) + "/" + data.length } });
    } },
  });
  vi.spyOn(client.auth, "getUser").mockResolvedValue({ data: { user: { id: userId } as User }, error: null });
  vi.mocked(createSupabaseServerClient).mockResolvedValue(client);
  return reads;
}

function request(overrides: Record<string, unknown> = {}) {
  return POST(new Request(base + "/dashboard/profile/export", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...identity, items: ["articles"], extras: [], mode: "archive", quoteId: null, ...overrides }),
  }));
}

async function unpack(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(response.headers.get("Content-Type")).toBe("application/zip");
  return unzipSync(new Uint8Array(await response.arrayBuffer()));
}

async function open(bytes: Uint8Array) {
  const book = new Workbook();
  await book.xlsx.load(new Uint8Array(bytes).buffer);
  return book;
}

it("checks session, active company and role before any business read", async () => {
  const reads = setup();
  for (const mismatch of [{ userId: tenantId }, { tenantId: userId }, { role: "admin" }]) {
    expect((await request(mismatch)).status).toBe(403);
  }
  expect((await request({ items: ["articles", "articles"] })).status).toBe(400);
  expect((await request({ items: ["secrets"] })).status).toBe(400);
  expect((await request({ mode: "preview", file: "../private" })).status).toBe(404);
  expect(reads).toHaveLength(0);
  const viewer = setup({}, "viewer");
  expect((await request({ items: ["summary"], role: "viewer" })).status).toBe(403);
  expect(viewer).toHaveLength(0);
});

it("reopens the full ZIP, keeps nested quantities, literal strings, missing prices and exact labor rates", async () => {
  const reads = setup({
    products: [fixture],
    estimate_assemblies: [{ id: "a", name: "Parent" }, { id: "b", name: "Enfant" }],
    estimate_assembly_members: [{ id: "ab", parent_assembly_id: "a", child_assembly_id: "b", quantity: 3 }],
    estimate_assembly_items: [{ id: "bp", assembly_id: "b", product_id: "p", unit_cost_ht_cents: 0, default_quantity: 0.15,
      h_mo: 0.02, source_metadata: { hours_per_unit: 0.13, other: "EXCLUDED" } }],
    supplier_pricebook: [{ id: "free", unit_price_cents: 0, zero_price_kind: "free" }, { id: "absent", unit_price_cents: 0 }],
    material_request_message_templates: [{ message_template: "Bonjour", line_template: "Texte de consultation" }],
  });
  const response = await request({ items: sectionIds, extras: optionIds });
  expect(response.headers.get("Content-Disposition")).toMatch(/^attachment; filename="MG1_.*Export-toutes-rubriques_.+\.zip"$/);
  const files = await unpack(response);
  const manifest = strFromU8(files["Inventaire.txt"]);
  for (const [name, bytes] of Object.entries(files)) {
    if (name === "Inventaire.txt") continue;
    expect(manifest).toContain(createHash("sha256").update(bytes).digest("hex") + "  " + name);
    if (name.endsWith(".xlsx")) expect((await open(bytes)).worksheets.length).toBeGreaterThan(0);
  }
  const products = (await open(files["Bibliotheque/Articles.xlsx"])).worksheets[0];
  expect(products.getCell("B2").value).toBe("=1+2");
  expect(products.getCell("D2").value).toBeNull();
  const kits = await open(files["Bibliotheque/Ouvrages.xlsx"]);
  expect(kits.getWorksheet("Sous-ouvrages")?.getRow(2).values).toEqual(expect.arrayContaining([3, "a", "b", "ab"]));
  const composition = kits.getWorksheet("Compositions")!;
  expect(composition.getCell("R2").value).toBe("p");
  expect(composition.getCell("H2").value).toBeNull();
  expect(composition.getCell("U2").value).toBe(0.13);
  const prices = (await open(files["Bibliotheque/Tarifs.xlsx"])).worksheets[0];
  expect(prices.getCell("E2").value).toBe(0);
  expect(prices.getCell("N2").value).toBe("Gratuit");
  expect(prices.getCell("E3").value).toBeNull();
  const profile = await open(files["Parametres/Identite.xlsx"]);
  expect(profile.getWorksheet("Profil")?.getCell("D2").value).toBe("travail@example.test");
  expect(JSON.stringify(profile.getWorksheet("Profil")?.getSheetValues())).not.toContain("EXCLUDED");
  expect(strFromU8(files["Modeles/Modeles.json"])).toContain("Texte de consultation");
  for (const url of reads) {
    if (url.pathname.endsWith("/profiles")) {
      expect(url.searchParams.get("id")).toBe("eq." + userId);
      expect(url.searchParams.get("select")).toBe("full_name,phone,job_title,work_email");
    } else if (!url.pathname.includes("/rpc/")) {
      expect(url.searchParams.get("tenant_id")).toBe("eq." + tenantId);
    }
    if (/\/(labor_roles|estimate_fo_preferences|estimate_projects)$/.test(url.pathname)) {
      expect(url.searchParams.get("user_id")).toBe("eq." + userId);
    }
    if (url.pathname.endsWith("/takeoff_personal_item_templates")) expect(url.searchParams.get("owner_id")).toBe("eq." + userId);
  }
});

it("does no work for unselected files, previews only the named workbook and refuses duplicate pages", async () => {
  const reads = setup({ products: [fixture] });
  const inventory: Inventory = await (await request({ mode: "inventory" })).json();
  expect(reads).toHaveLength(0);
  expect(inventory.files.map(f => f.name)).toEqual(["Bibliotheque/Articles.xlsx", "Inventaire.txt"]);
  const preview = await request({ mode: "preview", file: inventory.files[0].name });
  expect((await preview.json()).sheets[0].rows[1][1]).toBe("=1+2");
  expect(reads.map(url => url.pathname)).toEqual(["/rest/v1/products", "/rest/v1/supply_types"]);
  setup({ products: [fixture, fixture] });
  const invalid = await request();
  expect(invalid.status).toBe(500);
  expect(await invalid.text()).not.toContain("=1+2");
});

it("shares the current draft calculation with its detail, without adding old or archived versions or mixing currencies", async () => {
  const reads = setup({ estimate_versions: [
    version, { ...version, id: "prior", version_number: 1 },
    { ...version, id: "other", project_id: "two", estimate_projects: { ...SENT_ESTIMATE_PROJECT, id: "two" },
      currency: "GBP", status: "accepted", total_ht_cents: 6000 },
    { ...version, id: "old", status: "archived" },
  ] });
  const files = await unpack(await request({ items: ["summary", "quotes"], extras: ["tax", "history", "archived", "internal"], quoteId: version.id }));
  const workbook = await open(files["Devis/Recapitulatif.xlsx"]);
  const current = workbook.getWorksheet("Devis courants")!;
  expect(current.rowCount).toBe(3);
  expect(current.getCell("C2").value).toBe("FICT_D26001_V3");
  expect(current.getCell("I2").value).toBe(SENT_ESTIMATE_LIVE_HT_CENTS / 100);
  const totals = workbook.getWorksheet("Totaux courants")!;
  expect(totals.getCell("C2").value).toBe(156);
  expect(totals.getCell("C3").value).toBe(60);
  expect(workbook.getWorksheet("Historique hors total")?.rowCount).toBe(2);
  expect(workbook.getWorksheet("Archives hors total")?.rowCount).toBe(2);
  const detail = await open(files[Object.keys(files).find(key => key.includes(version.id))!]);
  expect(detail.getWorksheet("Resume")?.getSheetValues().some(row => Array.isArray(row) && row.includes(156))).toBe(true);
  expect(getEstimateVersionDetails).toHaveBeenCalledOnce();
  expect(reads[0].searchParams.get("estimate_projects.user_id")).toBe("eq." + userId);
  expect(pdf).not.toHaveBeenCalled();
});

it("rejects a changed revision, never uses an unlisted quote and reads drafts only through the native preview", async () => {
  setup({ estimate_versions: [version] }, "engineer", version.content_revision + 1);
  expect((await request({ items: ["quotes"], extras: ["internal"] })).status).toBe(409);
  expect((await request({ items: ["quotes"], extras: ["pdf"], quoteId: userId })).status).toBe(409);
  expect(pdf).not.toHaveBeenCalled();
  setup({ estimate_versions: [version] });
  pdf.mockResolvedValueOnce({ buffer: Buffer.from("%PDF") });
  const files = await unpack(await request({ items: ["quotes"], extras: ["pdf"] }));
  expect(Object.keys(files)).toEqual([expect.stringMatching(/-brouillon\.pdf$/), "Inventaire.txt"]);
  expect(pdf).toHaveBeenCalledWith(version.id, version.content_revision);
});

/** The two drafts, and what the readers of an estimate answer for them. */
function setupDrafts(lines: unknown[]) {
  vi.mocked(getEstimateVersionDetails).mockImplementation(async id =>
    ({ version: drafts.find(draft => draft.id === id), items: [], labor_roles: [], margin_tiers: [], is_labor_split_enabled: false }) as never);
  return setup({ estimate_versions: drafts, read_estimate_version_items: lines, labor_roles: [TODAY_LABOR_ROLE] });
}

it.each([
  ["a new line without a unit", blank, "Une unité est requise"],
  ["hours without a labour role", { ...blank, unit_code: "u", h_mo_per_unit: 1 }, "Un rôle de main-d'oeuvre est requis"],
])("exports the other quotes beside an unfinished one, and says what it leaves out: %s", async (_label, line, reason) => {
  setupDrafts([priced, line]);
  const response = await request({ items: ["articles", "summary", "quotes"], extras: ["internal", "tax"] });
  expect(response.headers.get(INCOMPLETE_QUOTES_HEADER)).toBe("1");
  const files = await unpack(response);
  const names = Object.keys(files);
  expect(names).toEqual(["Bibliotheque/Articles.xlsx", expect.stringContaining(drafts[0].id), "Devis/Recapitulatif.xlsx", "Inventaire.txt"]);

  const manifest = strFromU8(files["Inventaire.txt"]);
  expect(manifest).toContain(`FICT_D26002 · Affaire 2 · V3 · Excel absent : ${reason}`);
  expect(manifest).toContain(`FICT_D26002 · Affaire 2 · V3 · Montants absents du récapitulatif : ${reason}`);
  expect(manifest).not.toContain(drafts[1].id);

  const recap = await open(files["Devis/Recapitulatif.xlsx"]);
  const current = recap.getWorksheet("Devis courants")!;
  const column = (title: string) => (current.getRow(1).values as string[]).indexOf(title);
  expect(["HT", "TVA", "TTC", "Remarque"].map(title => current.getRow(2).getCell(column(title)).value))
    .toEqual([SENT_ESTIMATE_LIVE_HT_CENTS / 100, 31.2, 187.2, null]);
  expect(["HT", "TVA", "TTC", "Remarque"].map(title => current.getRow(3).getCell(column(title)).value))
    .toEqual([null, null, null, expect.stringContaining(reason)]);
  const totals = recap.getWorksheet("Totaux courants")!;
  expect(totals.rowCount).toBe(2);
  expect(totals.getRow(2).values).toEqual([undefined, "EUR", 1, SENT_ESTIMATE_LIVE_HT_CENTS / 100, 31.2, 187.2]);
});

it("says why when only an unfinished quote is asked for", async () => {
  setupDrafts([priced, blank]);
  const alone = { items: ["quotes"], extras: ["internal"], quoteId: drafts[1].id };
  const inventory: Inventory = await (await request({ ...alone, mode: "inventory" })).json();
  for (const response of [await request(alone), await request({ ...alone, mode: "preview", file: inventory.files[0].name })]) {
    expect(response.status).toBe(422);
    expect((await response.json()).error).toMatch(/^Aucun fichier disponible\. Une unité est requise/);
  }
});

it("leaves out the one PDF a quote cannot give, and refuses the archive for any other failure", async () => {
  setupDrafts([priced]);
  pdf.mockResolvedValueOnce({ buffer: Buffer.from("%PDF") })
    .mockRejectedValueOnce(unprocessableEntity("Une page déborde.", undefined, "ESTIMATE_PDF_PAGE_OVERFLOW"));
  const response = await request({ items: ["quotes"], extras: ["pdf"] });
  expect(response.headers.get(INCOMPLETE_QUOTES_HEADER)).toBe("1");
  const files = await unpack(response);
  expect(Object.keys(files)).toEqual([expect.stringContaining(drafts[0].id), "Inventaire.txt"]);
  expect(strFromU8(files["Inventaire.txt"])).toContain("FICT_D26002 · Affaire 2 · V3 · PDF absent : Une page déborde.");

  pdf.mockResolvedValueOnce({ buffer: Buffer.from("%PDF") }).mockRejectedValueOnce(internalError("Rendu impossible."));
  expect((await request({ items: ["quotes"], extras: ["pdf"] })).status).toBe(409);
  // A database failure is a 400 as an unfinished quote is: it must not pass for one.
  vi.mocked(getEstimateVersionDetails).mockRejectedValue(mapSupabaseError({ code: "57014", message: "timeout" }, "Lecture impossible."));
  expect((await request({ items: ["quotes"], extras: ["internal"] })).status).toBe(400);
});
