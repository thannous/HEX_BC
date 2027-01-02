import { coverAmount, headings, rowCells, validate, visibleRows } from "@/components/estimate-document/CommercialEstimateDocument";
import { DOCUMENT_MENTIONS, type DocumentMention } from "@/lib/estimates/document-mention";
import { estimateDocumentRowText } from "@/components/estimate-document/EstimateDocumentTableRows";
import { computeEstimateV3Breakdown, projectEstimateV3Snapshot } from "@/lib/estimates/engine-v3";
import { buildDpgfClientRows, DPGF_CLIENT_COLUMNS } from "@/lib/estimates/dpgf-client-export";
import { buildCanonicalEstimateSealPayload, computeEstimateSealHash } from "@/lib/estimates/estimate-seal";
import { fullyIncludedKitIds } from "@/lib/estimates/kit-presentation";
import { buildClientContract2 } from "@/lib/estimates/offer-contract-v2";
import { ESTIMATE_PDF_PRESETS, type EstimatePdfPreset } from "@/lib/estimates/pdf-layout";
import { prepareEstimateV3DocumentData, type EstimateItem } from "@/lib/estimates/prepare-estimate-document-data";
import { buildEstimateV3CsvRows } from "@/lib/estimates/v3-csv-export";
import { writeEstimateV3DpgfWorkbook, writeEstimateV3Workbook, type EstimateV3ExportDocument } from "@/lib/estimates/v3-export";
import { buildEstimateV3Input } from "@/lib/estimates/v3-persistence";

import {
  DATE_DEVIS, fingerprintId, LABOR_ROLES, OWNER, PROJECT, TENANT, VALIDITE_JOURS, V3_FAMILIES, type V3FamilySpec,
} from "./document-fingerprints-corpus";
import { canonicalize, sha256Hex, type CanonicalJson } from "./document-fingerprints-format";

/**
 * Reference of the engine 3 documents: what the client contract, the printed rows, the exports and the seal carry for
 * each family of V3_FAMILIES, from the stored rows to the figures, through the production functions. No database: the
 * server reads, the SQL freeze and the PDF bytes stay with the engine-v3-emission and engine-v3-exports journeys.
 *
 * A table is recorded row by row in its order, each cell under its column heading: a figure that moves to the next
 * column or the next row shows as much as one that changes.
 */

export const DOCUMENT_REFERENCE_PATH = "src/test/fixtures/engine-v3-documents.json";

/** Fixed, so that a change of the real letterhead leaves the contract hash alone. */
const COMPANY = {
  name: "Entreprise fictive", tagline: "Plomberie et chauffage",
  address: { street: "1 rue du Test", postalCode: "75000", city: "Paris" },
  registeredOffice: { street: "1 rue du Test", postalCode: "75000", city: "Paris" },
  phone: { landline: "01 00 00 00 00", mobile: "06 00 00 00 00" },
  legal: { siret: "000 000 000 00000", vat: "FR00000000000" },
};
const STORED_AT = `${DATE_DEVIS}T08:00:00.000Z`;

export const v3FamilyVersionId = (family: Pick<V3FamilySpec, "index">) => fingerprintId(400 + family.index);

/** The stored rows of a family, before any amount. */
function storedInputs(family: V3FamilySpec): EstimateItem[] {
  const ids = new Map(family.items.map((item, index) => [item.key, fingerprintId(50_000 + family.index * 100 + index + 1)]));
  return family.items.map((item) => {
    const line = item.kind === "line" ? item : null;
    const split = line?.split;
    return {
      id: ids.get(item.key)!, tenant_id: TENANT.id, version_id: v3FamilyVersionId(family), created_at: STORED_AT, updated_at: STORED_AT,
      parent_id: item.parent ? ids.get(item.parent)! : null, item_type: item.kind, position: item.position, title: item.title,
      line_nature: line?.nature ?? null, description: null, quantity: line?.quantity ?? null,
      unit_price_ht_cents: line?.unitPriceCents ?? null, unit_code: line?.unitCode ?? null,
      tax_rate_bp: line ? line.taxRateBp ?? family.settings.tax_rate_bp : null,
      pricing_status: line?.pricingStatus ?? "priced", imposed_pu_ht_cents: line?.imposedPuCents ?? null,
      k_fo: line?.kFo ?? 1, fo_provision: line?.foProvision ?? 1, fo_price_origin: null, h_mo_majoration: line?.majoration ?? 1, k_mo: line?.kMo ?? 1,
      h_mo_per_unit: line?.hoursPerUnit ?? null, labor_role_id: line?.role ? LABOR_ROLES[line.role].id : null,
      h_mo_atelier_per_unit: split?.hAtelier ?? null, k_mo_atelier: split?.kAtelier ?? null,
      labor_role_atelier_id: split ? LABOR_ROLES.atelier.id : null,
      h_mo_chantier_per_unit: split?.hChantier ?? null, k_mo_chantier: split?.kChantier ?? null,
      labor_role_chantier_id: split ? LABOR_ROLES.chantier.id : null,
      aid: null, product_id: null, category_id: null, supply_type_id: null, selected_supplier_price_id: null,
      source_provider: null, source_job_id: null, source_file_name: null, source_page: null, source_metadata: {},
      was_not_priced: false, status_reason: null, offer_choice: null,
    } as unknown as EstimateItem;
  });
}

/** The export document of a version frozen by the engine, as the server hands it to the document and the exports. */
function frozenDocument(family: V3FamilySpec) {
  const { labor_split_enabled: laborSplitEnabled, ...settings } = family.settings;
  const roles = Object.values(LABOR_ROLES);
  const inputs = storedInputs(family);
  const projection = projectEstimateV3Snapshot(computeEstimateV3Breakdown(buildEstimateV3Input({
    version: settings, lines: inputs, laborRatesById: new Map(roles.map((role) => [role.id as string, role.rate])), laborSplitEnabled,
  })), { laborRoles: roles.map((role) => ({ id: role.id, hourly_rate_cents: role.rate })) });
  const amounts = new Map(projection.items.map((item) => [item.id, item]));
  const hours = (value: string | null) => (value === null ? null : Number(value));
  const items = inputs.map((item) => {
    const line = amounts.get(item.id);
    return line ? { ...item, ...line, h_mo: hours(line.h_mo), h_mo_atelier: hours(line.h_mo_atelier), h_mo_chantier: hours(line.h_mo_chantier) } : item;
  });
  const version = {
    ...settings, ...projection.version,
    sale_coefficient_fo: settings.sale_coefficient_fo, sale_coefficient_mo: settings.sale_coefficient_mo,
    id: v3FamilyVersionId(family), tenant_id: TENANT.id, project_id: PROJECT.id, version_number: family.index, title: family.title,
    exclusions: family.exclusions, status: "draft", calc_engine_version: 3, currency: "EUR", date_devis: DATE_DEVIS, validite_jours: VALIDITE_JOURS,
    margin_mode: "fixed", margin_multiplier: 1, global_coefficient: 1, discount_mode: "simple", discount_steps: [], max_section_depth: 4,
    content_revision: 1, calc_snapshot_content_revision: 1, calc_snapshot_context: structuredClone(projection.context), seal_hash: null,
  } as unknown as EstimateV3ExportDocument["version"];
  const prepared = prepare(version, items, "fo_mo");
  return { version, items, prepared, frozen: true } satisfies EstimateV3ExportDocument;
}

function prepare(version: EstimateV3ExportDocument["version"], items: EstimateItem[], preset: EstimatePdfPreset) {
  return prepareEstimateV3DocumentData({
    calcEngineVersion: 3, items, version, currency: "EUR", validiteJours: VALIDITE_JOURS, layout: { ...ESTIMATE_PDF_PRESETS[preset] },
  });
}

/** The spaces of a printed amount depend on the ICU version of Node. */
const plainSpaces = (cell: unknown) => (typeof cell === "string" ? cell.replace(/\s+/g, " ").trim() : cell);

/** The filled cells of a table under their heading, row by row. A row is named by its place and its title. */
function table(columns: readonly string[], rows: ReadonlyArray<readonly unknown[]>) {
  if (new Set(columns).size !== columns.length) throw new Error(`Two columns carry the same heading: ${columns.join(", ")}.`);
  const title = Math.max(0, columns.indexOf("Désignation"));
  return Object.fromEntries(rows.flatMap((row, index) => {
    const cells = row.map((cell, column) => [columns[column] ?? `colonne ${column + 1}`, plainSpaces(cell)] as const)
      .filter(([, cell], column) => column !== title && cell !== null && cell !== undefined && cell !== "");
    const name = String(plainSpaces(row[title]) ?? "");
    return name || cells.length > 0 ? [[`${String(index + 1).padStart(2, "0")} ${name}`, Object.fromEntries(cells)]] : [];
  }));
}

/** Collects the rows an export writes, sheet by sheet. */
function workbookRecorder() {
  const sheets: Record<string, { columns?: Array<{ header: string }>; rows: unknown[][] }> = {};
  return {
    table: (name: string) => table(sheets[name].columns!.map((column) => column.header), sheets[name].rows),
    factory: () => ({
      addWorksheet: (name: string) => {
        const rows: unknown[][] = [];
        const sheet = { rows, addRow: (values: unknown[]) => { rows.push(values); return { commit() {} }; }, commit() {} };
        return (sheets[name] = sheet);
      },
      commit: async () => {},
    }),
  };
}

export async function computeDocumentReference(family: V3FamilySpec): Promise<Record<string, unknown>> {
  const document = frozenDocument(family);
  const { version, items, prepared } = document;
  const contractOf = (data: typeof prepared) => buildClientContract2({
    version: {
      id: version.id, tenantId: TENANT.id, projectId: PROJECT.id, number: family.index, contentRevision: 1, calcEngineVersion: 3,
      dateDevis: DATE_DEVIS, validiteJours: VALIDITE_JOURS, currency: "EUR", contractorRole: family.settings.contractor_role,
      taxRateBp: family.settings.tax_rate_bp,
    },
    project: {
      name: PROJECT.name, reference: PROJECT.reference, estimateReference: PROJECT.estimateReference,
      clientName: PROJECT.clientName, siteAddress: PROJECT.siteAddress,
    },
    issuer: { userId: OWNER.id, displayName: OWNER.fullName, displayRole: OWNER.jobTitle, phone: OWNER.phone, email: OWNER.workEmail },
    company: COMPANY, sourceRows: items, prepared: data, exclusions: family.exclusions,
  });
  const contract = contractOf(prepared);
  /** The rows the client reads, in the PDF and on the portal. */
  const printed = (preset: EstimatePdfPreset) => {
    const data = prepare(version, items, preset);
    const model = validate({ contract: contractOf(data), layout: data.layout, terms: null });
    const columns = headings(data.layout);
    const html = estimateDocumentRowText({ ...data, currency: "EUR", v3LinesById: data.v3.linesById, includedKits: fullyIncludedKitIds(items) });
    const designation = (title: string, mention?: DocumentMention) =>
      mention ? `${DOCUMENT_MENTIONS[mention].label} ${title}` : title;
    return {
      pdf: table(columns, visibleRows(model).map((row) => {
        const { values, mention } = rowCells(row, model);
        return [designation(values[0]!, mention), ...values.slice(1)];
      })),
      html: table(columns, html.map((row) => [row.kind === "line" ? designation(row.title, row.mention)
        : row.number ? `${row.number} ${row.title}` : row.title,
        ...(row.kind === "line" ? [row.quantity, row.unit] : ["", ""]), ...row.prices, row.total])),
      cover: plainSpaces(coverAmount(model.contract)),
    };
  };
  const identity = {
    projectName: PROJECT.name, projectReference: PROJECT.reference, projectClient: PROJECT.clientName, projectAuthor: OWNER.fullName,
    versionNumber: family.index, versionTitle: family.title, versionStatus: "draft", dateDevis: DATE_DEVIS, versionId: version.id,
  };
  const none = new Map<string, string>();
  const laborRoleNameById = new Map<string, string>(Object.values(LABOR_ROLES).map((role) => [role.id, role.name]));
  const estimate = workbookRecorder();
  await writeEstimateV3Workbook({ identity, document, stream: process.stdout, workbookWriterFactory: estimate.factory });
  const dpgf = workbookRecorder();
  await writeEstimateV3DpgfWorkbook({ identity, document, supplyTypeById: none, laborRoleNameById, categoryById: none,
    stream: process.stdout, workbookWriterFactory: dpgf.factory });
  const [csvColumns, ...csvRows] = buildEstimateV3CsvRows({ document, supplyTypeById: none, laborRoleNameById, supplierLabels: () => ["", "", ""] });
  return {
    totals: prepared.v3.totals,
    lines: Object.fromEntries(items.filter((item) => item.item_type === "line").map((item) => [item.title, {
      pu: item.pu_ht_cents, gross: item.snapshot_gross_ht_cents, grossFo: item.snapshot_gross_fo_ht_cents,
      net: item.line_total_ht_cents, netFo: item.snapshot_fo_ht_cents, netMo: item.snapshot_mo_ht_cents,
      netMoAtelier: item.snapshot_mo_atelier_ht_cents, netMoChantier: item.snapshot_mo_chantier_ht_cents,
      tax: item.line_tax_cents, ttc: item.line_total_ttc_cents,
    }])),
    contract: {
      rows: Object.fromEntries(contract.rows.map((row) => [row.title, Object.fromEntries(Object.entries(row)
        .filter(([key]) => key.endsWith("Cents") || key === "quantity" || key === "taxRateBp" || key === "pricingStatus"))])),
      totals: contract.totals,
    },
    printed: { unitPrices: printed("client_detailed"), foMo: printed("fo_mo") },
    exports: {
      devis: estimate.table("Devis"),
      resume: estimate.table("Resume"),
      dpgf: dpgf.table("Données"),
      dpgfMetadata: dpgf.table("Metadata"),
      dpgfClient: table(DPGF_CLIENT_COLUMNS, buildDpgfClientRows(document).map((row) => row.cells)),
      csv: table(csvColumns as string[], csvRows),
    },
    sha256: {
      contract: sha256Hex(JSON.stringify(canonicalize(contract))),
      seal: computeEstimateSealHash(buildCanonicalEstimateSealPayload({ version, items })),
    },
  };
}

export async function buildDocumentReference(): Promise<Record<string, CanonicalJson>> {
  const families: Record<string, CanonicalJson> = {};
  for (const family of V3_FAMILIES) families[family.key] = canonicalize(await computeDocumentReference(family));
  return families;
}
