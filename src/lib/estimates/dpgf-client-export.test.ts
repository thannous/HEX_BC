import { Workbook, type Worksheet } from "exceljs";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/estimates/version-read-server", () => ({
  getEstimateVersionDetails: vi.fn(),
}));
vi.mock("@/lib/estimates/v3-export", async (original) => ({
  ...await original<typeof import("@/lib/estimates/v3-export")>(),
  loadEstimateV3ExportDocument: vi.fn(),
}));

import {
  buildDpgfClientFilename,
  DPGF_CLIENT_COLUMNS,
  DPGF_CLIENT_RESERVE,
  DPGF_CLIENT_TO_SPECIFY,
  ESTIMATE_DPGF_CLIENT_EXPORT_V3_ONLY,
  ESTIMATE_DPGF_CLIENT_KIT_COMPONENT_PROVISIONAL,
  ESTIMATE_DPGF_CLIENT_OFFER_CHOICE_UNREADABLE,
  ESTIMATE_DPGF_CLIENT_PROVISIONAL_MENTION_REQUIRED,
  streamEstimateVersionDpgfClientXlsx,
} from "@/lib/estimates/dpgf-client-export";
import { computeEstimateV3Breakdown, projectEstimateV3Snapshot } from "@/lib/estimates/engine-v3";
import { fixtureLineId, v3Line, v3Params } from "@/lib/estimates/engine-v3/oracle.fixtures";
import type { EstimateV3ItemInput, EstimateV3Params } from "@/lib/estimates/engine-v3/types";
import { prepareEstimateV3DocumentData, type EstimateItem } from "@/lib/estimates/prepare-estimate-document-data";
import { loadEstimateV3ExportDocument, type EstimateV3ExportDocument } from "@/lib/estimates/v3-export";
import { frozenV3ExportDocument, takeoffProvisionMetadata } from "@/lib/estimates/v3-export-document.fixtures";
import { getEstimateVersionDetails } from "@/lib/estimates/version-read-server";

// Fictional plumbing estimate: two levels and zones, then networks, every line status, a trade kit, a POSE SEULE line,
// internal costs that must never reach the client file (FO coefficient, labour hours and rate, sale coefficients, a
// reserve's basis and note, the kit's components).

const VERSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LEVEL_1 = "a0000000-0000-4000-8000-000000000001";
const NETWORK_COLD = "a0000000-0000-4000-8000-000000000002";
const NETWORK_HOT = "a0000000-0000-4000-8000-000000000003";
const LEVEL_2 = "a0000000-0000-4000-8000-000000000004";
const KIT = "a0000000-0000-4000-8000-000000000005";
const DECIDED = { decided_by: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", decided_at: "2026-12-08T10:00:00.000Z" };
const PROVISIONAL = { kind: "provisional_quantity", basis: "private_estimate", note: null,
  established_on: "plans indice B", to_confirm_by: "métré contradictoire", ...DECIDED };
const PROVISIONAL_SENTENCE =
  "Tube cuivre Ø 14 : quantité provisionnelle de 12,5 ml, établie sur plans indice B, à confirmer selon métré contradictoire.";
const RESERVE_NOTE = "RÉSERVE CONFIDENTIELLE : attendre le relevé du gainage";

type Section = { id: string; parent: string | null; position: number; title: string; metadata?: Record<string, unknown> };
type Line = { n: number; parent: string; position: number; title: string; input: Partial<EstimateV3ItemInput>;
  offer_choice?: unknown; line_nature?: EstimateItem["line_nature"] };

const SECTIONS: Section[] = [
  { id: LEVEL_1, parent: null, position: 0, title: "Niveau R+1 · Zone Nord" },
  { id: NETWORK_COLD, parent: LEVEL_1, position: 0, title: "Réseau eau froide" },
  { id: NETWORK_HOT, parent: LEVEL_1, position: 1, title: "Réseau eau chaude" },
  { id: KIT, parent: NETWORK_COLD, position: 2, title: "Kit nourrice collective", metadata: { kit_metier: true } },
  { id: LEVEL_2, parent: null, position: 1, title: "Niveau R+2 · Zone Sud" },
];

const LINES: Line[] = [
  { n: 1, parent: NETWORK_COLD, position: 0, title: "Tube cuivre Ø 14",
    input: { quantity: "12.5", unit_price_ht_cents: 1234, k_fo: "1.15", h_mo_per_unit: "0.25", labor_rate_cents: 4000, unit_code: "ml" } },
  { n: 2, parent: NETWORK_COLD, position: 1, title: "Raccord à sertir Ø 14",
    input: { quantity: "3", unit_price_ht_cents: 333, unit_code: "u" } },
  { n: 3, parent: NETWORK_HOT, position: 0, title: "Calorifuge des colonnes",
    input: { quantity: "40", unit_price_ht_cents: 900, unit_code: "ml", pricing_status: "not_priced" },
    offer_choice: { kind: "reserve", basis: "private_estimate", code: "pending_survey", note: RESERVE_NOTE, ...DECIDED } },
  { n: 4, parent: NETWORK_HOT, position: 1, title: "Colliers de fixation",
    input: { quantity: "10", unit_price_ht_cents: 120, unit_code: "u", pricing_status: "included" } },
  { n: 5, parent: LEVEL_2, position: 0, title: "Nourrice sanitaire",
    input: { quantity: "1", unit_price_ht_cents: 0, unit_code: "u", pricing_status: "not_priced" } },
  // Priced without any price: to be specified.
  { n: 6, parent: LEVEL_2, position: 1, title: "Vanne d'arrêt Ø 20",
    input: { quantity: "2", unit_price_ht_cents: 0, unit_code: "u" } },
  { n: 7, parent: LEVEL_2, position: 2, title: "Essais d'étanchéité",
    input: { quantity: "1", unit_price_ht_cents: 5000, unit_code: "fft", pricing_status: "for_memory" } },
  { n: 8, parent: LEVEL_2, position: 3, title: "Ballon d'eau chaude 200 L",
    input: { quantity: "1", unit_price_ht_cents: 48999, k_fo: "1.08", h_mo_per_unit: "3", labor_rate_cents: 4000, unit_code: "u" } },
  // A positive PU whose amount rounds to 0,00 €: priced, not to be specified.
  { n: 9, parent: LEVEL_2, position: 4, title: "Bouchon de purge",
    input: { quantity: "0.001", unit_price_ht_cents: 10, unit_code: "u" } },
  { n: 10, parent: KIT, position: 0, title: "Composant caché Alpha", input: { quantity: "1", unit_price_ht_cents: 2500, unit_code: "u" } },
  { n: 11, parent: KIT, position: 1, title: "Composant caché Bêta",
    input: { quantity: "1", unit_price_ht_cents: 0, unit_code: "u", pricing_status: "not_priced" } },
  { n: 12, parent: LEVEL_2, position: 5, title: "Pose de radiateur fourni", line_nature: "pose_only",
    input: { quantity: "2", unit_price_ht_cents: 0, h_mo_per_unit: "1.5", labor_rate_cents: 4000, unit_code: "u" } },
];

function documentItem(overrides: Partial<EstimateItem>): EstimateItem {
  return {
    aid: null, product_id: null, id: fixtureLineId(1), created_at: "2026-12-01T08:00:00.000Z", updated_at: "2026-12-01T08:00:00.000Z",
    tenant_id: "22222222-2222-4222-8222-222222222222", version_id: "44444444-4444-4444-8444-444444444444", parent_id: null,
    item_type: "line", line_nature: "supply_and_labor", position: 0, title: "Ligne", description: null, quantity: null,
    unit_price_ht_cents: null, tax_rate_bp: 2000, k_fo: 1, fo_price_origin: null, fo_provision: 1, h_mo: null, h_mo_majoration: 1,
    k_mo: 1, h_mo_atelier: null, k_mo_atelier: null, labor_role_atelier_id: null, h_mo_chantier: null, k_mo_chantier: null,
    labor_role_chantier_id: null, pu_ht_cents: null, labor_role_id: null, category_id: null, supply_type_id: null,
    selected_supplier_price_id: null, source_provider: null, source_job_id: null, source_file_name: null, source_page: null,
    source_metadata: {}, snapshot_pu_ht_cents: null, snapshot_fo_ht_cents: null, snapshot_mo_ht_cents: null,
    snapshot_mo_atelier_ht_cents: null, snapshot_mo_chantier_ht_cents: null, line_total_ht_cents: null, line_tax_cents: null,
    line_total_ttc_cents: null, unit_code: null, pricing_status: "priced", h_mo_per_unit: null, h_mo_atelier_per_unit: null,
    h_mo_chantier_per_unit: null, snapshot_gross_ht_cents: null, snapshot_gross_fo_ht_cents: null, was_not_priced: false,
    status_reason: null, offer_choice: null,
    ...overrides,
  };
}

/** The document the server prepares from a version frozen by the pure engine (same path as the PDF and exports). */
function frozenDocument(options: {
  params?: Partial<EstimateV3Params>; status?: string; exclusions?: string | null; provisional?: boolean;
  tubeSource?: EstimateItem["source_metadata"];
  /** A provisional quantity on the kit's first component (line 10), hidden from the client. */
  kitProvisional?: boolean;
} = {}) {
  const inputs = LINES.map((line) => v3Line(line.n, { parent_id: line.parent, ...line.input }));
  const breakdown = computeEstimateV3Breakdown({
    params: v3Params({ sale_coefficient_fo: 1.3, sale_coefficient_mo: 1.1, ...options.params }), items: inputs,
  });
  const projection = projectEstimateV3Snapshot(breakdown);
  const items: EstimateItem[] = [
    ...SECTIONS.map((section) => documentItem({ id: section.id, parent_id: section.parent, position: section.position,
      item_type: "section", line_nature: null, title: section.title, tax_rate_bp: null,
      source_metadata: (section.metadata ?? {}) as EstimateItem["source_metadata"] })),
    ...LINES.map((line, index) => {
      const snapshot = projection.items[index];
      const input = inputs[index];
      return documentItem({
        id: input.id, parent_id: line.parent, position: line.position, title: line.title,
        ...(line.n === 1 && options.tubeSource ? { source_provider: "takeoff", source_metadata: options.tubeSource } : {}),
        quantity: Number(input.quantity), unit_price_ht_cents: Number(input.unit_price_ht_cents), unit_code: input.unit_code,
        k_fo: Number(input.k_fo), h_mo_per_unit: input.h_mo_per_unit === null ? null : Number(input.h_mo_per_unit),
        pricing_status: breakdown.lines[index].pricing_status, tax_rate_bp: breakdown.lines[index].tax_rate_bp,
        was_not_priced: breakdown.lines[index].pricing_status === "not_priced",
        offer_choice: (((options.provisional && line.n === 1) || (options.kitProvisional && line.n === 10)
          ? PROVISIONAL : line.offer_choice) ?? null) as EstimateItem["offer_choice"],
        ...(line.line_nature ? { line_nature: line.line_nature } : {}),
        pu_ht_cents: snapshot.pu_ht_cents, snapshot_pu_ht_cents: snapshot.snapshot_pu_ht_cents,
        snapshot_gross_ht_cents: snapshot.snapshot_gross_ht_cents, snapshot_gross_fo_ht_cents: snapshot.snapshot_gross_fo_ht_cents,
        line_total_ht_cents: snapshot.line_total_ht_cents, line_tax_cents: snapshot.line_tax_cents,
        line_total_ttc_cents: snapshot.line_total_ttc_cents, snapshot_fo_ht_cents: snapshot.snapshot_fo_ht_cents,
        snapshot_mo_ht_cents: snapshot.snapshot_mo_ht_cents, snapshot_mo_atelier_ht_cents: snapshot.snapshot_mo_atelier_ht_cents,
        snapshot_mo_chantier_ht_cents: snapshot.snapshot_mo_chantier_ht_cents,
      });
    }),
  ];
  const version = {
    contractor_role: "principal",
    gross_ht_cents: projection.version.gross_ht_cents, discount_applied_cents: projection.version.discount_applied_cents,
    commercial_rounding_cents: projection.version.commercial_rounding_cents, total_ht_cents: projection.version.total_ht_cents,
    total_tax_cents: projection.version.total_tax_cents, total_ttc_cents: projection.version.total_ttc_cents,
    rounding_adjustment_cents: 0, calc_snapshot_context: structuredClone(projection.context),
    discount_bp: projection.version.discount_bp, discount_amount_cents: projection.version.discount_amount_cents, tax_rate_bp: 2000,
    currency: "EUR", status: options.status ?? "draft", date_devis: "2026-12-09", sale_coefficient_fo: 1.3,
    sale_coefficient_mo: 1.1, exclusions: options.exclusions ?? null,
  };
  const prepared = prepareEstimateV3DocumentData({ calcEngineVersion: 3, items, version, currency: "EUR", validiteJours: 30 });
  const document = { version: version as unknown as EstimateV3ExportDocument["version"], items, prepared, frozen: true };
  return { document, breakdown, projection };
}

function mockVersion(calcEngineVersion: number) {
  vi.mocked(getEstimateVersionDetails).mockResolvedValue({
    version: { calc_engine_version: calcEngineVersion, version_number: 2,
      estimate_projects: { name: "Résidence Les Tilleuls / Bât. A", reference: "AFF-2026-014" } },
  } as never);
}

async function exportWorkbook(document: EstimateV3ExportDocument) {
  mockVersion(3);
  vi.mocked(loadEstimateV3ExportDocument).mockResolvedValue(document);
  const exported = await streamEstimateVersionDpgfClientXlsx(VERSION_ID);
  const buffer = Buffer.from(await new Response(exported.stream).arrayBuffer());
  const workbook = new Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  return { workbook, filename: exported.filename, buffer };
}

type Row = { values: unknown[]; designation: string };

/** Every row of the sheet as six cells (1-based columns 1 to 6), with any cell beyond them. */
function readRows(sheet: Worksheet): Row[] {
  const rows: Row[] = [];
  sheet.eachRow({ includeEmpty: true }, (row) => {
    const values = (row.values as unknown[]).slice(1);
    rows.push({ values, designation: typeof values[1] === "string" ? values[1] : "" });
  });
  return rows;
}

function findRow(rows: Row[], designation: string | RegExp): Row {
  const row = rows.find((candidate) => typeof designation === "string"
    ? candidate.designation === designation : designation.test(candidate.designation));
  if (!row) throw new Error(`Row not found: ${String(designation)}`);
  return row;
}

function lineGross(breakdown: ReturnType<typeof computeEstimateV3Breakdown>, n: number) {
  return breakdown.lines.find((line) => line.id === fixtureLineId(n))!;
}

describe("DPGF client export", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("prints Inclus in place of a zero price for a fully included kit", async () => {
    const document = frozenV3ExportDocument([
      { title: "Composant caché", metadata: {}, pricing_status: "included" },
    ]);
    document.items[0].source_metadata = { kit_metier: true };
    const { workbook } = await exportWorkbook(document);
    const rows = readRows(workbook.worksheets[0]);
    const row = findRow(rows, "ARMY lot");
    expect(row.values[4]).toBe("Inclus");
    expect(row.values[5] ?? null).toBeNull();
    expect(rows.some(other => other.designation === "Composant caché")).toBe(false);
  });

  it("writes one sheet with exactly the six client columns and no internal data", async () => {
    const { document } = frozenDocument();
    const { workbook } = await exportWorkbook(document);

    expect(workbook.worksheets.map((sheet) => [sheet.name, sheet.state])).toEqual([["DPGF", "visible"]]);
    const sheet = workbook.worksheets[0];
    const rows = readRows(sheet);
    expect(rows[0].values).toEqual([...DPGF_CLIENT_COLUMNS]);
    expect(DPGF_CLIENT_COLUMNS).toEqual(["N°", "Désignation", "Quantité", "Unité", "PU HT", "Montant HT"]);
    expect(sheet.columnCount).toBe(6);
    for (let index = 1; index <= sheet.columnCount; index += 1) expect(sheet.getColumn(index).hidden).toBe(false);

    const texts: string[] = [];
    sheet.eachRow({ includeEmpty: true }, (row) => {
      expect(row.hidden).toBe(false);
      row.eachCell({ includeEmpty: true }, (cell, column) => {
        expect(column).toBeLessThanOrEqual(6);
        expect(cell.note).toBeUndefined();
        expect(cell.formula).toBeUndefined();
        if (typeof cell.value === "string") texts.push(cell.value);
      });
    });
    const allText = texts.join("\n");
    expect(allText).not.toMatch(/K ?FO|K ?MO|\bMO\b|\bFO\b/);
    expect(allText).not.toMatch(/achat|coef|temps|heure|déboursé|marge|famille|rôle|atelier|chantier|majoration|transport/i);
    // The reserve's basis, code and note stay internal (offer-choice.ts): the client reads only that it is not priced.
    expect(allText).not.toMatch(/RÉSERVE CONFIDENTIELLE|Devis privé|relevé|private_estimate|pending_survey/);
    // A trade kit is presented by its aggregate only, as in the client document: no component reaches the file.
    expect(allText).not.toMatch(/Composant caché/);
    for (const name of ["1,3", "1.3", "1,1", "1.1", "1,15", "1.15", "1,08", "1.08"]) expect(texts).not.toContain(name);

    expect(workbook.creator).toBe("");
    expect(workbook.lastModifiedBy).toBe("");
    for (const property of [workbook.title, workbook.subject, workbook.keywords, workbook.description, workbook.category,
      workbook.company, workbook.manager]) {
      expect(property ?? "").toBe("");
    }
    expect(workbook.definedNames.model).toEqual([]);
  });

  it("keeps network material overrides and their justifications out of every part of the client XLSX", async () => {
    const tubeSource = {
      ...takeoffProvisionMetadata({ forced: true, forced_reason: "rule_false_positive" }),
      verification_justification: { reason_code: "system_documented", system_reference: "ARMY-CERT-INTERNE-685" },
      forced_justifications: ["ARMY-REVUE-INTERNE-685"],
    };
    const { document } = frozenDocument({ tubeSource });
    expect(document.items.find(item => item.id === fixtureLineId(1))?.source_metadata).toEqual(tubeSource);
    const { workbook, buffer } = await exportWorkbook(document);
    const ordinary = await exportWorkbook(frozenDocument().document);
    const rows = readRows(workbook.worksheets[0]);
    expect(findRow(rows, "Tube cuivre Ø 14").values[2]).toBe(12.5);
    expect(rows).toEqual(readRows(ordinary.workbook.worksheets[0]));
    for (const [part, bytes] of Object.entries(unzipSync(buffer))) {
      expect(strFromU8(bytes), part).not.toMatch(
        /rule_false_positive|system_documented|ARMY-CERT-INTERNE-685|ARMY-REVUE-INTERNE-685|takeoff_provision|verification_justification|forced_justifications/,
      );
    }
  });

  it("keeps the estimate sections as headings, with each line amount equal to the engine's, to the cent", async () => {
    const { document, breakdown } = frozenDocument();
    const { workbook } = await exportWorkbook(document);
    const rows = readRows(workbook.worksheets[0]);

    expect(rows.slice(1, 4).map((row) => row.values.slice(0, 2))).toEqual([
      ["01", "Niveau R+1 · Zone Nord"],
      ["01.1", "Réseau eau froide"],
      ["01.1.1", "Tube cuivre Ø 14"],
    ]);
    const tube = findRow(rows, "Tube cuivre Ø 14");
    const tubeLine = lineGross(breakdown, 1);
    expect(tube.values).toEqual(["01.1.1", "Tube cuivre Ø 14", 12.5, "ml", tubeLine.pu_ht_cents! / 100, tubeLine.gross_ht_cents / 100]);
    expect(Math.round((tube.values[5] as number) * 100)).toBe(tubeLine.gross_ht_cents);
    const fitting = findRow(rows, "Raccord à sertir Ø 14");
    expect(Math.round((fitting.values[5] as number) * 100)).toBe(lineGross(breakdown, 2).gross_ht_cents);
    const tank = findRow(rows, "Ballon d'eau chaude 200 L");
    expect(Math.round((tank.values[4] as number) * 100)).toBe(lineGross(breakdown, 8).pu_ht_cents);
    expect(Math.round((tank.values[5] as number) * 100)).toBe(lineGross(breakdown, 8).gross_ht_cents);
  });

  it("writes a subtotal per section and the HT total, a partial total that counts the lines to be specified", async () => {
    const { document, breakdown, projection } = frozenDocument();
    const { workbook } = await exportWorkbook(document);
    const rows = readRows(workbook.worksheets[0]);
    const cents = (row: Row) => Math.round((row.values[5] as number) * 100);
    const gross = (...lines: number[]) => lines.reduce((sum, n) => sum + lineGross(breakdown, n).gross_ht_cents, 0);

    expect(cents(findRow(rows, /^Sous-total HT Réseau eau froide — Total partiel : 1 poste à préciser$/))).toBe(gross(1, 2, 10));
    expect(cents(findRow(rows, /^Sous-total HT Réseau eau chaude — Total partiel : 1 poste à préciser$/))).toBe(0);
    expect(cents(findRow(rows, /^Sous-total HT Niveau R\+1 · Zone Nord — Total partiel : 2 postes à préciser$/))).toBe(gross(1, 2, 10));
    expect(cents(findRow(rows, /^Sous-total HT Niveau R\+2 · Zone Sud — Total partiel : 2 postes à préciser$/))).toBe(gross(8, 9, 12));

    const total = findRow(rows, /^Total HT — Total partiel : 4 postes à préciser$/);
    expect(cents(total)).toBe(projection.version.total_ht_cents);
    expect(cents(total)).toBe(gross(1, 2, 10, 8, 9, 12));
    expect(findRow(rows, /^Total partiel : 4 postes à préciser, non compris/).values[5]).toBeUndefined();
    expect(rows.some((row) => /TVA|TTC/.test(row.designation))).toBe(false);
  });

  it("keeps lines without a price visible, with their mention and an empty amount, never a silent zero", async () => {
    const { document } = frozenDocument();
    const { workbook } = await exportWorkbook(document);
    const rows = readRows(workbook.worksheets[0]);

    const expectMention = (designation: string, mention: string) => {
      const row = findRow(rows, designation);
      expect(row.values[4]).toBe(mention);
      expect(row.values[5]).toBeUndefined();
    };
    expectMention("Calorifuge des colonnes", DPGF_CLIENT_RESERVE);
    expectMention("Nourrice sanitaire", DPGF_CLIENT_TO_SPECIFY);
    expectMention("Vanne d'arrêt Ø 20", DPGF_CLIENT_TO_SPECIFY);
    expectMention("Colliers de fixation", "Inclus");
    expectMention("Essais d'étanchéité", "Pour mémoire");
    expect(DPGF_CLIENT_RESERVE).toBe("Réserve : non chiffrée dans la présente offre");
    // A 0,00 € amount only under a positive published PU, or on a subtotal that says it is partial.
    for (const row of rows.slice(1)) {
      if (row.values[5] !== 0) continue;
      if (row.values[0]) expect(row.values[4]).toBeGreaterThan(0);
      else expect(row.designation).toMatch(/^Sous-total HT .* — Total partiel : \d+ postes? à préciser$/);
    }
  });

  it("keeps the published PU and 0,00 € of a priced line whose amount rounds to zero, without counting it", async () => {
    const { document, breakdown } = frozenDocument();
    const { workbook } = await exportWorkbook(document);
    const rows = readRows(workbook.worksheets[0]);

    const plug = lineGross(breakdown, 9);
    expect(plug.pu_ht_cents).toBeGreaterThan(0);
    expect(plug.gross_ht_cents).toBe(0);
    expect(findRow(rows, "Bouchon de purge").values).toEqual(["02.5", "Bouchon de purge", 0.001, "u", plug.pu_ht_cents! / 100, 0]);
    // Without any price, the priced line stays to be specified (and is the second of R+2's two).
    expect(lineGross(breakdown, 6).pu_ht_cents).toBe(0);
    expect(findRow(rows, "Vanne d'arrêt Ø 20").values.slice(4)).toEqual([DPGF_CLIENT_TO_SPECIFY]);
    findRow(rows, /^Sous-total HT Niveau R\+2 · Zone Sud — Total partiel : 2 postes à préciser$/);
  });

  it("writes a trade kit on one line at its aggregate amount, counting its components to be specified", async () => {
    const { document, breakdown } = frozenDocument();
    const { workbook } = await exportWorkbook(document);
    const rows = readRows(workbook.worksheets[0]);

    const kit = findRow(rows, /^Kit nourrice collective/);
    expect(kit.values).toEqual(["01.1.3", "Kit nourrice collective — Total partiel : 1 poste à préciser", undefined, undefined,
      undefined, lineGross(breakdown, 10).gross_ht_cents / 100]);
    expect(rows.filter((row) => /Kit nourrice collective|Composant caché/.test(row.designation))).toEqual([kit]);
    expect(rows.some((row) => typeof row.values[0] === "string" && row.values[0].startsWith("01.1.3."))).toBe(false);
  });

  it("prints the POSE SEULE mention with the designation, as the client document does", async () => {
    const { document, breakdown } = frozenDocument();
    const { workbook } = await exportWorkbook(document);
    const rows = readRows(workbook.worksheets[0]);

    const pose = findRow(rows, "Pose de radiateur fourni POSE SEULE");
    expect(pose.values.slice(4)).toEqual([lineGross(breakdown, 12).pu_ht_cents! / 100, lineGross(breakdown, 12).gross_ht_cents / 100]);
  });

  it("exports an issued version from its frozen snapshot, whatever the line inputs say since", async () => {
    const { document, projection } = frozenDocument({ status: "sent" });
    // Prices and coefficients changed after the issue: the client file still reads the snapshot.
    const changed = document.items.map((item) => item.item_type === "line"
      ? { ...item, unit_price_ht_cents: (item.unit_price_ht_cents ?? 0) * 3, k_fo: 2 } : item);
    const { workbook } = await exportWorkbook({ ...document, items: changed });
    const rows = readRows(workbook.worksheets[0]);

    const tube = findRow(rows, "Tube cuivre Ø 14");
    expect(Math.round((tube.values[4] as number) * 100)).toBe(projection.items[0].snapshot_pu_ht_cents);
    expect(Math.round((tube.values[5] as number) * 100)).toBe(projection.items[0].snapshot_gross_ht_cents);
    expect(Math.round((findRow(rows, /^Total HT/).values[5] as number) * 100)).toBe(projection.version.total_ht_cents);
  });

  it("shows the commercial discount between the gross and the net HT total, as the document does", async () => {
    const { document, projection } = frozenDocument({ params: { discount_bp: 500 } });
    const { workbook } = await exportWorkbook(document);
    const rows = readRows(workbook.worksheets[0]);
    const cents = (row: Row) => Math.round((row.values[5] as number) * 100);

    expect(projection.version.discount_applied_cents).toBeGreaterThan(0);
    expect(cents(findRow(rows, "Total HT brut"))).toBe(projection.version.gross_ht_cents);
    expect(cents(findRow(rows, "Remise commerciale (5 %)"))).toBe(-projection.version.discount_applied_cents);
    expect(cents(findRow(rows, /^Total HT net — Total partiel : 4 postes à préciser$/))).toBe(projection.version.total_ht_cents);
    // Subtotals and kits sum the lines' gross amounts: with a discount, they say so (the editor shows net ones).
    expect(rows.filter((row) => /^Sous-total HT|^Kit /.test(row.designation)).map((row) => row.designation)).toEqual([
      "Kit nourrice collective (avant remise) — Total partiel : 1 poste à préciser",
      "Sous-total HT Réseau eau froide (avant remise) — Total partiel : 1 poste à préciser",
      "Sous-total HT Réseau eau chaude (avant remise) — Total partiel : 1 poste à préciser",
      "Sous-total HT Niveau R+1 · Zone Nord (avant remise) — Total partiel : 2 postes à préciser",
      "Sous-total HT Niveau R+2 · Zone Sud (avant remise) — Total partiel : 2 postes à préciser",
    ]);
  });

  it("writes the frozen document list separately from the service limits", async () => {
    const { document } = frozenDocument({ exclusions: "Documents de référence du chiffrage (1)\n• Plan 71.pdf · réf. aabbccddeeff\n\nHors annexe" });
    const { workbook } = await exportWorkbook(document);
    const rows = readRows(workbook.worksheets[0]).map(row => row.designation);
    expect(rows.slice(rows.indexOf("Documents de référence du chiffrage")).filter(Boolean)).toEqual([
      "Documents de référence du chiffrage", "Plan 71.pdf · réf. aabbccddeeff", "Précisions et limites de prestation", "Hors annexe",
    ]);
  });

  it("writes the service limits text the client document prints", async () => {
    const { document } = frozenDocument({ exclusions: "Les prestations suivantes ne sont pas chiffrées :\n- Calorifuge des colonnes" });
    const { workbook } = await exportWorkbook(document);
    const rows = readRows(workbook.worksheets[0]);
    const heading = rows.findIndex((row) => row.designation === "Précisions et limites de prestation");
    expect(rows.slice(heading + 1).map((row) => row.designation))
      .toEqual(["Les prestations suivantes ne sont pas chiffrées :", "- Calorifuge des colonnes"]);
  });

  it("refuses a draft whose limits text does not announce a provisional quantity, naming the line", async () => {
    mockVersion(3);
    vi.mocked(loadEstimateV3ExportDocument).mockResolvedValue(frozenDocument({ provisional: true }).document);

    const refusal = await streamEstimateVersionDpgfClientXlsx(VERSION_ID).catch((error: unknown) => error);
    expect(refusal).toMatchObject({ status: 409, code: ESTIMATE_DPGF_CLIENT_PROVISIONAL_MENTION_REQUIRED });
    expect((refusal as Error).message).toBe("DPGF client non exporté. Le texte « Précisions et limites de prestation » doit "
      + "annoncer la quantité provisionnelle de la ligne 01.1.1 « Tube cuivre Ø 14 » : insérez sa phrase, relisez, enregistrez.");
  });

  it("refuses a draft whose limits text keeps a stale provisional quantity sentence", async () => {
    mockVersion(3);
    vi.mocked(loadEstimateV3ExportDocument).mockResolvedValue(frozenDocument({
      exclusions: "Raccord à sertir Ø 14 : quantité provisionnelle de 5 u, établie sur plans indice A, à confirmer selon visite.",
    }).document);

    const refusal = await streamEstimateVersionDpgfClientXlsx(VERSION_ID).catch((error: unknown) => error);
    expect(refusal).toMatchObject({ status: 409, code: ESTIMATE_DPGF_CLIENT_PROVISIONAL_MENTION_REQUIRED });
    expect((refusal as Error).message).toMatch(/une phrase « quantité provisionnelle » qui ne correspond plus à aucune ligne/);
  });

  it("exports a draft whose provisional quantity is announced, and an issued version on its snapshot", async () => {
    const announced = await exportWorkbook(frozenDocument({ provisional: true, exclusions: PROVISIONAL_SENTENCE }).document);
    expect(readRows(announced.workbook.worksheets[0]).at(-1)?.designation).toBe(PROVISIONAL_SENTENCE);

    const issued = await exportWorkbook(frozenDocument({ provisional: true, status: "sent" }).document);
    findRow(readRows(issued.workbook.worksheets[0]), "Tube cuivre Ø 14");
  });

  it("refuses a draft with an offer choice the send gate cannot read, naming the lines", async () => {
    mockVersion(3);
    const { document } = frozenDocument();
    // Line 2: unreadable at reading (handed over as null). Line 8: a priced line carrying a reserve, no provisional quantity.
    const reserve = LINES.find((line) => line.n === 3)!.offer_choice as EstimateItem["offer_choice"];
    const items = document.items.map((item) => item.id === fixtureLineId(8) ? { ...item, offer_choice: reserve } : item);
    vi.mocked(loadEstimateV3ExportDocument).mockResolvedValue({ ...document, items, unreadableOfferChoiceIds: [fixtureLineId(2)] });

    const refusal = await streamEstimateVersionDpgfClientXlsx(VERSION_ID).catch((error: unknown) => error);
    expect(refusal).toMatchObject({ status: 409, code: ESTIMATE_DPGF_CLIENT_OFFER_CHOICE_UNREADABLE });
    expect((refusal as Error).message).toBe("DPGF client non exporté. Une réserve ou une quantité provisionnelle est déclarée "
      + "sur les lignes 01.1.2 « Raccord à sertir Ø 14 », 02.4 « Ballon d'eau chaude 200 L », mais l'outil ne sait pas la "
      + "relire : un administrateur la déclare de nouveau depuis la ligne (bouton « Hypothèse »).");

    // An issued version leaves on its snapshot.
    const issued = frozenDocument({ status: "sent" }).document;
    await exportWorkbook({ ...issued, unreadableOfferChoiceIds: [fixtureLineId(2)] });
  });

  it("refuses a provisional quantity on a hidden kit component, draft or issued", async () => {
    for (const status of ["draft", "sent"]) {
      mockVersion(3);
      vi.mocked(loadEstimateV3ExportDocument).mockResolvedValue(frozenDocument({ kitProvisional: true, status }).document);

      const refusal = await streamEstimateVersionDpgfClientXlsx(VERSION_ID).catch((error: unknown) => error);
      expect(refusal).toMatchObject({ status: 409, code: ESTIMATE_DPGF_CLIENT_KIT_COMPONENT_PROVISIONAL });
      expect((refusal as Error).message).toBe("DPGF client non exporté. La ligne 01.1.3.1 « Composant caché Alpha » est un "
        + "composant de kit, que le DPGF client ne publie pas, et porte une quantité provisionnelle dont la phrase le "
        + "décrirait au client. Retirez sa quantité provisionnelle, ou sortez ce composant du kit pour l'annoncer sur sa propre ligne.");
    }
  });

  it("names the file DPGF_<affaire>_<version>.xlsx without forbidden characters", async () => {
    const { document } = frozenDocument();
    const { filename } = await exportWorkbook(document);
    expect(filename).toBe("DPGF_Residence_Les_Tilleuls_Bat._A_v2.xlsx");
    expect(buildDpgfClientFilename({ projectName: "  ", projectReference: "AFF:2026/014*", versionNumber: 3 }))
      .toBe("DPGF_AFF_2026_014_v3.xlsx");
    expect(buildDpgfClientFilename({ projectName: "«»", projectReference: null, versionNumber: 1 })).toBe("DPGF_affaire_v1.xlsx");
    expect(buildDpgfClientFilename({ projectName: "x".repeat(200), projectReference: null, versionNumber: 1 }))
      .toMatch(/^DPGF_x{80}_v1\.xlsx$/);
  });

  it("refuses a v1 version with a named conflict, before reading any document", async () => {
    mockVersion(1);
    await expect(streamEstimateVersionDpgfClientXlsx(VERSION_ID)).rejects.toMatchObject({
      status: 409, code: ESTIMATE_DPGF_CLIENT_EXPORT_V3_ONLY,
    });
    expect(loadEstimateV3ExportDocument).not.toHaveBeenCalled();
  });
});
