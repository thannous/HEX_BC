import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/estimates/version-read-server", () => ({
  getEstimateVersionDetails: vi.fn(),
}));

import { type WorkbookWriterFactory } from "@/lib/estimates/export-stream";
import { streamEstimateVersionDpgfXlsx } from "@/lib/estimates/dpgf-export";
import { normalizeMappedRowsForEstimateCreation } from "@/lib/affaires/import-flow";
import { detectImportProfile } from "@/lib/imports/optima-profile";
import { normalizeHeaderValue } from "@/lib/imports/tabular-normalization";
import { getEstimateVersionDetails } from "@/lib/estimates/version-read-server";
import { resolveEstimateLineTruth } from "@/lib/estimates/line-truth";
import {
  SENT_ENGINE_1_LINE,
  SENT_ENGINE_1_VERSION,
  SENT_ESTIMATE_IDS,
  SENT_ESTIMATE_PROJECT,
  TODAY_LABOR_ROLE,
} from "@/test/fixtures/sent-estimate";

const VERSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

type CapturedWorksheet = {
  name: string;
  columns?: Array<{ header: string; key: string; width?: number }>;
  rows: unknown[][];
  committed: boolean;
};

function createWorkbookHarness() {
  const worksheets: CapturedWorksheet[] = [];

  const workbookWriterFactory: WorkbookWriterFactory = async (stream) => {
    const writable = stream as {
      write: (chunk: Uint8Array | Buffer | string) => void;
      end: () => void;
    };

    return {
      addWorksheet(name) {
        const sheet: CapturedWorksheet = {
          name,
          rows: [],
          committed: false,
        };
        worksheets.push(sheet);

        return {
          get columns() {
            return sheet.columns;
          },
          set columns(value) {
            sheet.columns = value;
            if (!value || sheet.rows.length > 0) return;
            sheet.rows.push(value.map((column) => column.header));
          },
          addRow(value) {
            return {
              font: undefined as { bold?: boolean } | undefined,
              getCell() {
                return {};
              },
              eachCell(callback: (cell: Record<string, unknown>) => void) {
                (Array.isArray(value) ? value : []).forEach(() => {
                  callback({});
                });
              },
              commit() {
                sheet.rows.push(Array.isArray(value) ? value : []);
              },
            };
          },
          getRow(index) {
            const rowValues = sheet.rows[index - 1] ?? [];

            return {
              commit() {},
              getCell() {
                return {};
              },
              eachCell(callback: (cell: Record<string, unknown>) => void) {
                (Array.isArray(rowValues) ? rowValues : []).forEach(() => {
                  callback({});
                });
              },
            };
          },
          commit() {
            sheet.committed = true;
          },
        };
      },
      async commit() {
        writable.write(Buffer.from("xlsx-binary"));
        writable.end();
      },
    };
  };

  return {
    workbookWriterFactory,
    worksheets,
  };
}

describe("streamEstimateVersionDpgfXlsx", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("exports split MO atelier/chantier columns when labor split is enabled", async () => {
    vi.mocked(getEstimateVersionDetails).mockResolvedValue({
      version: {
        id: VERSION_ID,
        version_number: 2,
        title: "Split MO",
        date_devis: "2026-02-22",
        estimate_projects: {
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          user_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          name: "Projet Split",
          reference: "SPLIT/2026",
          client_name: "Client Split",
        },
      },
      items: [
        {
          id: "line-split-1",
          item_type: "line",
          parent_id: null,
          position: 1,
          title: "Pose split",
          description: "u",
          quantity: 1,
          unit_price_ht_cents: 10000,
          tax_rate_bp: 2000,
          k_fo: 1,
          h_mo: null,
          h_mo_majoration: 1,
          k_mo: null,
          h_mo_atelier: 1.5,
          k_mo_atelier: 1.1,
          labor_role_atelier_id: "role-atelier",
          h_mo_chantier: 2,
          k_mo_chantier: 1.3,
          labor_role_chantier_id: "role-chantier",
          pu_ht_cents: null,
          labor_role_id: null,
          category_id: null,
          supply_type_id: null,
          line_total_ht_cents: null,
          line_tax_cents: null,
          line_total_ttc_cents: null,
        },
      ],
      supply_types: [],
      labor_roles: [
        {
          id: "role-atelier",
          name: "Role Atelier",
          hourly_rate_cents: 4500,
        },
        {
          id: "role-chantier",
          name: "Role Chantier",
          hourly_rate_cents: 5500,
        },
      ],
      categories: [],
    } as never);

    const { workbookWriterFactory, worksheets } = createWorkbookHarness();
    const exported = await streamEstimateVersionDpgfXlsx(VERSION_ID, {
      workbookWriterFactory,
      isLaborSplitEnabled: true,
    });

    const bytes = Buffer.from(await new Response(exported.stream).arrayBuffer());
    expect(bytes.byteLength).toBeGreaterThan(0);

    const dataSheet = worksheets.find((sheet) => sheet.name === "Données");
    const lineRow = dataSheet?.rows[1] as unknown[];

    expect(lineRow[8]).toBe(3.5);
    expect(lineRow[9]).toBeCloseTo((1.5 * 1.1 + 2 * 1.3) / 3.5, 6);
    expect(lineRow[11]).toBe("Atelier: Role Atelier / Chantier: Role Chantier");
    expect(lineRow[13]).toBe(1.5);
    expect(lineRow[14]).toBe(1.1);
    expect(lineRow[15]).toBe("Role Atelier");
    expect(lineRow[16]).toBe(2);
    expect(lineRow[17]).toBe(1.3);
    expect(lineRow[18]).toBe("Role Chantier");

    const disabledHarness = createWorkbookHarness();
    const disabledExport = await streamEstimateVersionDpgfXlsx(VERSION_ID, {
      workbookWriterFactory: disabledHarness.workbookWriterFactory,
      isLaborSplitEnabled: false,
    });
    await new Response(disabledExport.stream).arrayBuffer();

    const disabledSheet = disabledHarness.worksheets.find(
      (sheet) => sheet.name === "Données"
    );
    const disabledLineRow = disabledSheet?.rows[1] as unknown[];

    expect(disabledLineRow[8]).toBe(0);
    expect(disabledLineRow[9]).toBe(1);
    expect(disabledLineRow[11]).toBe("");
    expect(disabledLineRow.slice(13, 19)).toEqual([
      null,
      null,
      "",
      null,
      null,
      "",
    ]);
  });


  // 2.3 review (P-11, C-11): the user-facing DPGF export wrote the raw coefficient under a bare
  // « Majoration MO », a second human convention; its re-import refused every line
  // (undeclared unit) and read « Prix unitaire HT EUR » as a control price. The export now
  // writes « Majoration MO (%) » and is a declared import profile, as the editor export.
  it("re-imports its own lines with the same values", async () => {
    vi.mocked(getEstimateVersionDetails).mockResolvedValue({
      version: {
        id: VERSION_ID, version_number: 1, title: "Aller-retour", date_devis: "2026-10-16",
        estimate_projects: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", user_id: null, name: "Projet", reference: "AR", client_name: null },
      },
      items: [{
        id: "line-1", item_type: "line", parent_id: null, position: 1, title: "Beton arme", description: "m3",
        quantity: 3, unit_price_ht_cents: 12550, tax_rate_bp: 2000, k_fo: 1, h_mo: 4, h_mo_majoration: 1.15, k_mo: 1,
        h_mo_atelier: null, k_mo_atelier: null, labor_role_atelier_id: null, h_mo_chantier: null, k_mo_chantier: null,
        labor_role_chantier_id: null, pu_ht_cents: null, labor_role_id: null, category_id: null, supply_type_id: null,
        line_total_ht_cents: null, line_tax_cents: null, line_total_ttc_cents: null,
      }],
      supply_types: [],
      labor_roles: [],
      categories: [],
    } as never);
    const { workbookWriterFactory, worksheets } = createWorkbookHarness();
    const exported = await streamEstimateVersionDpgfXlsx(VERSION_ID, { workbookWriterFactory, isLaborSplitEnabled: false });
    await new Response(exported.stream).arrayBuffer();
    const [headerRow, lineRow] = worksheets.find((sheet) => sheet.name === "Données")!.rows as unknown[][];

    // The key both upload parsers store for each exported header.
    const keys = headerRow.map((header, index) => normalizeHeaderValue(header, index));
    const profile = detectImportProfile(keys);
    expect(profile?.id).toBe("dpgf_export");
    const rawRow = Object.fromEntries(keys.map((key, index) => [key, lineRow[index]]));
    const mappedRow = Object.fromEntries(
      Object.entries(profile?.mapping ?? {}).map(([source, target]) => [target, rawRow[source]]),
    );
    const reimported = normalizeMappedRowsForEstimateCreation(
      [{ id: "line-1", payload: { mapped_row: mappedRow } }],
      { marginMultiplier: 1, defaultTaxRateBp: 2000 },
    );
    expect(reimported.invalidLines).toEqual([]);
    expect(reimported.validLines[0]).toMatchObject({
      title: "Beton arme", description: "m3", quantity: 3, unitPriceHtCents: 12550, hMo: 4, hMoMajoration: 1.15,
    });
  });

  // TI-686 D10/D12 (H9): the DPGF export is a client document. A takeoff line forced past the apply guard, or entered as
  // a hypothesis, is exported as the ordinary line it prints as: neither its marker nor its internal status reaches it.
  it("exports a takeoff provision as an ordinary line", async () => {
    const exportWith = async (sourceMetadata: Record<string, unknown>) => {
      const item = {
        id: "line-1", item_type: "line" as const, parent_id: null, position: 1, title: "Tube cuivre", description: "ml",
        quantity: 12.5, unit_price_ht_cents: 1234, tax_rate_bp: 2000, k_fo: 1, h_mo: 0, h_mo_majoration: 1, k_mo: 1,
        h_mo_atelier: null, k_mo_atelier: null, labor_role_atelier_id: null, h_mo_chantier: null, k_mo_chantier: null,
        labor_role_chantier_id: null, pu_ht_cents: null, labor_role_id: null, category_id: null, supply_type_id: null,
        line_total_ht_cents: null, line_tax_cents: null, line_total_ttc_cents: null, source_provider: "takeoff",
        source_file_name: "plan-fictif.pdf", source_level: "C", source_metadata: sourceMetadata,
      };
      vi.mocked(getEstimateVersionDetails).mockResolvedValue({
        version: {
          id: VERSION_ID, version_number: 1, title: "Provisions", date_devis: "2026-11-09",
          estimate_projects: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", user_id: null, name: "Projet", reference: "P3", client_name: null },
        },
        // As the server reads it: each line with its internal line truth.
        items: [{ ...item, line_truth: resolveEstimateLineTruth(item) }],
        supply_types: [], labor_roles: [], categories: [],
      } as never);
      const { workbookWriterFactory, worksheets } = createWorkbookHarness();
      const exported = await streamEstimateVersionDpgfXlsx(VERSION_ID, { workbookWriterFactory, isLaborSplitEnabled: false });
      await new Response(exported.stream).arrayBuffer();
      return worksheets;
    };
    const itemId = "c3000000-0000-4000-8000-000000000301";
    const ordinary = await exportWith({ takeoff_item_id: itemId });
    const provision = await exportWith({ takeoff_item_id: itemId, takeoff_provision: {
      version: 1, job_id: "c3000000-0000-4000-8000-000000000201",
      sources: [{ takeoff_item_id: itemId, forced: true, forced_reason: null, entry_category: null }],
    } });
    expect(provision).toEqual(ordinary);
    expect(JSON.stringify(provision)).toContain("Tube cuivre");
    expect(JSON.stringify(provision)).not.toMatch(/takeoff_provision|Provision interne|Hypothèse|forç|dérogation/);
  });

  // DPGF exports written before this fix carry the raw coefficient under « Majoration MO ».
  it("reads the legacy « Majoration MO » column of its earlier exports as a coefficient", () => {
    const keys = ["Type", "AID", "Désignation", "Quantité", "Unité", "Prix unitaire HT EUR", "Famille FO", "K FO", "h MO", "K MO", "Majoration MO", "Rôle MO"]
      .map((header, index) => normalizeHeaderValue(header, index));
    const profile = detectImportProfile(keys);
    expect(profile?.id).toBe("dpgf_export");
    expect(profile?.mapping).toMatchObject({ Majoration_MO: "h_mo_majoration_coefficient", Prix_unitaire_HT_EUR: "unit_price_ht" });
  });

  // A sent version is read from its frozen amounts: the line was sent at 12,00 €/h and its role costs
  // 15,00 €/h today (src/test/fixtures/sent-estimate.ts).
  describe("a sent version", () => {
    const exportLine = async (version: object, line: object, status: string) => {
      vi.mocked(getEstimateVersionDetails).mockResolvedValue({
        version: { ...version, status, estimate_projects: SENT_ESTIMATE_PROJECT },
        items: [line],
        supply_types: [],
        labor_roles: [TODAY_LABOR_ROLE],
        categories: [],
      } as never);
      const { workbookWriterFactory, worksheets } = createWorkbookHarness();
      const exported = await streamEstimateVersionDpgfXlsx(SENT_ESTIMATE_IDS.version, {
        workbookWriterFactory,
        isLaborSplitEnabled: false,
      });
      await new Response(exported.stream).arrayBuffer();
      return worksheets.find((sheet) => sheet.name === "Données")?.rows[1] as unknown[];
    };


    // Named exception (resolveEstimateCostingSheetSource): the DPGF of an engine-1 version exports
    // its inputs, read-only once sent, and re-imports with the same values.
    it("exports the inputs of an engine-1 version", async () => {
      const sent = await exportLine(SENT_ENGINE_1_VERSION, SENT_ENGINE_1_LINE, "sent");
      expect(sent.slice(5, 12)).toEqual([50, "", 1, 2, 1, 100, "Poseur fictif"]);
    });
  });
});
