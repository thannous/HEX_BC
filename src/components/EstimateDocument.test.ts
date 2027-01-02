import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  EstimateDocument,
  type EstimateDocumentProps,
} from "@/components/EstimateDocument";
import { EstimateDocumentTotalsV3 } from "@/components/estimate-document/EstimateDocumentTotalsV3";
import { EstimateDocumentRows } from "@/components/estimate-document/EstimateDocumentRows";
import { documentColumns, prepareDocumentTable, type DocumentRowText } from "@/components/estimate-document/EstimateDocumentTableRows";
import { EstimateV3DraftSummary } from "@/components/estimates/v3/EstimateV3DraftSummary";
import { ESTIMATE_PDF_PRESETS } from "@/lib/estimates/pdf-layout";
import { frozenV3ExportDocument } from "@/lib/estimates/v3-export-document.fixtures";
import { togglePreliminary } from "@/lib/estimates/preliminary";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import type { Database } from "@/types/database";

vi.mock("next/image", () => ({
  default: function NextImageMock() {
    return null;
  },
}));

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

function createEstimateItem(
  overrides: Partial<EstimateItem> = {},
): EstimateItem {
  return {
    aid: null,
    h_mo_atelier_per_unit: null,
    h_mo_chantier_per_unit: null,
    h_mo_per_unit: null,
    line_nature: null,
    pricing_status: "priced",
    product_id: null,
    snapshot_gross_fo_ht_cents: null,
    snapshot_gross_ht_cents: null,
    unit_code: null,
    id: overrides.id ?? crypto.randomUUID(),
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    tenant_id: "tenant-test",
    version_id: "version-test",
    parent_id: null,
    item_type: "line",
    position: 0,
    title: "Ligne test",
    description: null,
    quantity: 1,
    unit_price_ht_cents: 0,
    tax_rate_bp: 2000,
    k_fo: 1,
    fo_price_origin: null, fo_provision: 1, status_reason: null, was_not_priced: false, offer_choice: null,
    h_mo: 0,
    h_mo_majoration: 1,
    k_mo: 1,
    h_mo_atelier: null,
    k_mo_atelier: null,
    labor_role_atelier_id: null,
    h_mo_chantier: null,
    k_mo_chantier: null,
    labor_role_chantier_id: null,
    pu_ht_cents: 0,
    labor_role_id: null,
    category_id: null,
    supply_type_id: null,
    selected_supplier_price_id: null,
    line_total_ht_cents: 0,
    line_tax_cents: 0,
    line_total_ttc_cents: 0,
    ...overrides,
    source_provider: overrides.source_provider ?? null,
    source_job_id: overrides.source_job_id ?? null,
    source_file_name: overrides.source_file_name ?? null,
    source_page: overrides.source_page ?? null,
    source_metadata: overrides.source_metadata ?? {},
    snapshot_pu_ht_cents: overrides.snapshot_pu_ht_cents ?? null,
    snapshot_fo_ht_cents: overrides.snapshot_fo_ht_cents ?? null,
    snapshot_mo_ht_cents: overrides.snapshot_mo_ht_cents ?? null,
    snapshot_mo_atelier_ht_cents:
      overrides.snapshot_mo_atelier_ht_cents ?? null,
    snapshot_mo_chantier_ht_cents:
      overrides.snapshot_mo_chantier_ht_cents ?? null,
  };
}

function createSection(overrides: Partial<EstimateItem> = {}): EstimateItem {
  return createEstimateItem({
    item_type: "section",
    title: "Section test",
    quantity: null,
    unit_price_ht_cents: null,
    pu_ht_cents: null,
    line_total_ht_cents: null,
    line_tax_cents: null,
    line_total_ttc_cents: null,
    ...overrides,
  });
}

const BASE_PROPS: Omit<EstimateDocumentProps, "items"> = {
  projectName: "Projet test",
  projectClient: null,
  projectReference: null,
  versionNumber: 1,
  dateDevis: "2026-01-01",
  validiteJours: 30,
  marginMultiplier: 1,
  discountCents: 0,
  taxRateBp: 2000,
  currency: "EUR",
  isLaborSplitEnabled: false,
  laborRateById: {},
  totalHtCents: 0,
  totalTaxCents: 0,
  totalTtcCents: 0,
};

function renderEstimateDocument(
  items: EstimateItem[],
  overrides: Partial<Omit<EstimateDocumentProps, "items">> = {},
) {
  return renderToStaticMarkup(
    createElement(EstimateDocument, {
      ...BASE_PROPS,
      ...overrides,
      items,
    }),
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function formatCurrencyForTest(
  cents: number,
  currency: SupportedEstimateCurrency,
) {
  return formatCurrency(cents, currency);
}

function findTableRowMarkup(markup: string, token: string): string {
  const pattern = new RegExp(
    `<tr[^>]*>[\\s\\S]*?${escapeRegExp(token)}[\\s\\S]*?<\\/tr>`,
    "g",
  );
  const matches = markup.match(pattern) ?? [];
  expect(matches).toHaveLength(1);
  return matches[0] ?? "";
}

function expectSectionSummaryInRow(
  rowMarkup: string,
  totals: {
    htCents: number;
  },
) {
  expect(rowMarkup).toContain(formatCurrency(totals.htCents, "EUR"));
  expect(rowMarkup).not.toContain("FO ");
  expect(rowMarkup).not.toContain("MO ");
  expect(rowMarkup).not.toContain("TTC ");
  expect(rowMarkup).not.toContain("HT ");
}

function expectSectionSummary(
  markup: string,
  sectionTitle: string,
  totals: {
    htCents: number;
  },
) {
  const rowMarkup = findTableRowMarkup(markup, sectionTitle);
  expectSectionSummaryInRow(rowMarkup, totals);
}

// TI-768: the v3 print preview shows the affaire's interlocutor under the client, each line only when filled.
describe("EstimateDocument - interlocuteur du devis (TI-768)", () => {
  const text = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  it("imprime l'interlocuteur sous le nom du client", () => {
    const markup = text(renderEstimateDocument([], { projectClient: "SCI Les Pins Fictive", projectClientContact: {
      name: "Camille Fictive", jobTitle: null, phone: "06 00 00 00 09", email: "camille.fictive@example.invalid" } }));
    expect(markup).toContain("SCI Les Pins Fictive À l'attention de Camille Fictive Tél. 06 00 00 00 09 camille.fictive@example.invalid");
  });
  it("n'imprime rien sans interlocuteur", () => {
    expect(text(renderEstimateDocument([], { projectClient: "SCI Les Pins Fictive" }))).not.toContain("attention de");
  });
});

it("identifie le préchiffrage de la trame A et réserve la signature au devis ferme", () => {
  const firm = renderEstimateDocument([]);
  const options = {
    templateA: true,
    exclusions: togglePreliminary(""),
    projectReference: "Dossier B", vatReverseCharge: true,
    layout: { ...ESTIMATE_PDF_PRESETS.client_detailed, includeTerms: true },
    terms: { templateId: "fixture", title: "CGV fictives", body: "Clause témoin", version: 1,
      capturedAt: "2026-01-01", legalReviewedAt: "2025-12-01" },
  };
  const standard = renderEstimateDocument([], { ...options, templateA: false });
  expect(standard).toContain("PRÉCHIFFRAGE SANS VALEUR CONTRACTUELLE");
  expect(standard).toContain("Clause témoin");
  const preliminary = renderEstimateDocument([], options);
  expect(firm).toContain("Proposition commerciale");
  expect(firm).toContain("Bon pour accord du client");
  expect(firm).not.toContain("Établissement principal");
  expect(preliminary).not.toContain("Proposition commerciale");
  expect(preliminary).toMatch(/Informations de l.*offre.*Référence interne : Dossier B/u);
  expect(preliminary).not.toContain("Référence projet");
  expect(preliminary).toContain("Montant HT :");
  expect(preliminary).toContain("TVA : Autoliquidation");
  expect(preliminary).not.toContain("TVA due par le preneur");
  expect(standard).toContain("TVA due par le preneur");
  expect(standard).toContain("Référence projet : Dossier B");
  expect(preliminary).toContain("Préchiffrage");
  expect(preliminary).toContain("Document non contractuel");
  expect(preliminary).not.toMatch(/annexe|CGV|Clause témoin|Validité|PRÉCHIFFRAGE SANS VALEUR/u);
  expect(renderEstimateDocument([], { ...options, issuedEstimateReference: null })).not.toContain("Clause témoin");
  expect(preliminary).toContain("Cette estimation ne nous engage pas");
  expect(preliminary).toContain("une étude plus complète");
  expect(preliminary).not.toMatch(/Bon pour accord|Cachet et signature/iu);
});

it("reprend les montants du PDF dans l’aperçu du préchiffrage en autoliquidation", () => {
  const render = (compactPreliminary: boolean) => renderToStaticMarkup(createElement(EstimateDocumentTotalsV3, {
    currency: "EUR", compactPreliminary,
    footer: { netHtCents: 12300, grossHtCents: 12300, payableTtcCents: 12300, taxCents: 0, taxByRate: [],
      reverseCharge: true, discountCents: 0, discountRateBp: null, commercialRoundingCents: 0 },
  })).replace(/<[^>]+>/gu, " ").replace(/\s+/gu, " ");
  expect(render(true)).toContain("Total HT 123,00 € TVA : Autoliquidation Total TTC 123,00 €");
  expect(render(false)).not.toContain("Total TTC");
});

it.each([false, true])("prints the version date only in the offer information on template A (preliminary %s)", preliminary => {
  const exclusions = preliminary ? togglePreliminary("") : "";
  const print = (templateA: boolean) => renderEstimateDocument([], { templateA, exclusions, dateDevis: "2024-02-29" })
    .replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  const text = print(true);
  expect(text).toContain("Informations de l'offre Date d'établissement 29/02/2024");
  expect(text.match(/29\/02\/2024/g)).toHaveLength(1);
  expect(text).not.toMatch(/date d.émission/i);
  expect(text.includes("Validité")).toBe(!preliminary);
  expect(print(false)).not.toContain("Date d'établissement");
});

describe("EstimateDocument - EST-121", () => {
  it("garde un seul total principal en autoliquidation", () => {
    const totalHtCents = 123_456;
    const formattedTotal = formatCurrencyForTest(totalHtCents, "EUR");
    const markup = renderEstimateDocument([], {
      totalHtCents,
      totalTaxCents: 0,
      totalTtcCents: totalHtCents,
      vatReverseCharge: true,
    });

    expect(markup.match(new RegExp(escapeRegExp(formattedTotal), "g"))).toHaveLength(1);
    expect(markup.match(/>Total HT</g)).toHaveLength(2);
    expect(markup).toContain("Autoliquidation");
    expect(markup).not.toContain("Total TTC");
  });

  it("affiche le total HT d'une section avec remise proportionnelle", () => {
    const sectionId = "section-target";
    const items: EstimateItem[] = [
      createSection({ id: sectionId, title: "Section cible", position: 1 }),
      createSection({
        id: "section-other",
        title: "Section autre",
        position: 2,
      }),
      createEstimateItem({
        id: "line-target",
        parent_id: sectionId,
        title: "Ligne cible",
        position: 1,
        quantity: 2,
        unit_price_ht_cents: 1000,
        k_fo: 1,
        h_mo: 3,
        k_mo: 1,
        labor_role_id: "role-a",
      }),
      createEstimateItem({
        id: "line-other",
        parent_id: "section-other",
        title: "Ligne autre",
        position: 1,
        quantity: 1,
        unit_price_ht_cents: 1500,
        k_fo: 1,
        h_mo: 0,
        k_mo: 1,
      }),
    ];

    const markup = renderEstimateDocument(items, {
      marginMultiplier: 2,
      discountCents: 1000,
      taxRateBp: 2000,
      laborRateById: { "role-a": 500 },
    });

    expectSectionSummary(markup, "Section cible", {
      htCents: 6300,
    });
    expectSectionSummary(markup, "Section autre", {
      htCents: 2700,
    });
  });

  it("inclut les lignes des sous-sections dans le total de la section parente", () => {
    const parentSectionId = "section-parent";
    const childSectionId = "section-child";
    const items: EstimateItem[] = [
      createSection({
        id: parentSectionId,
        title: "Section parent",
        position: 1,
      }),
      createSection({
        id: childSectionId,
        parent_id: parentSectionId,
        title: "Sous-section",
        position: 1,
      }),
      createEstimateItem({
        id: "line-parent",
        parent_id: parentSectionId,
        title: "Ligne parent",
        position: 2,
        quantity: 1,
        unit_price_ht_cents: 1000,
        k_fo: 1,
        h_mo: 0,
        k_mo: 1,
      }),
      createEstimateItem({
        id: "line-child",
        parent_id: childSectionId,
        title: "Ligne enfant",
        position: 1,
        quantity: 1,
        unit_price_ht_cents: 500,
        k_fo: 1,
        h_mo: 0,
        k_mo: 1,
      }),
    ];

    const markup = renderEstimateDocument(items, {
      marginMultiplier: 1,
      discountCents: 0,
      taxRateBp: 2000,
    });

    expectSectionSummary(markup, "Section parent", {
      htCents: 1500,
    });
    expectSectionSummary(markup, "Sous-section", {
      htCents: 500,
    });
  });

  it("affiche MO atelier/chantier en mode split actif", () => {
    const sectionId = "section-split";
    const lineId = "line-split";
    const items: EstimateItem[] = [
      createSection({ id: sectionId, title: "Section split", position: 1 }),
      createEstimateItem({
        id: lineId,
        parent_id: sectionId,
        title: "Ligne split",
        position: 1,
        quantity: 1,
        unit_price_ht_cents: 1000,
        k_fo: 1,
        h_mo: 0,
        k_mo: 1,
        h_mo_majoration: 1,
        h_mo_atelier: 1,
        k_mo_atelier: 1,
        labor_role_atelier_id: "role-atelier",
        h_mo_chantier: 2,
        k_mo_chantier: 1,
        labor_role_chantier_id: "role-chantier",
      }),
    ];

    const markup = renderEstimateDocument(items, {
      marginMultiplier: 1,
      discountCents: 0,
      taxRateBp: 2000,
      isLaborSplitEnabled: true,
      laborRateById: {
        "role-atelier": 500,
        "role-chantier": 300,
      },
    });

    expectSectionSummary(markup, "Section split", {
      htCents: 2100,
    });

    const lineRowMarkup = findTableRowMarkup(markup, "Ligne split");
    expect(lineRowMarkup).not.toContain("Maj:");
  });
});

describe("Tableaux de lecture et d’impression", () => {
  it("harmonise la ponctuation du devis imprimable", () => {
    const html = renderEstimateDocument([createEstimateItem({ title: "Pose – l’appareil" })], {
      templateA: true, projectClient: "L’atelier — client", projectName: "Bâtiment – cour", projectSiteAddress: "Rue de l’Église",
      exclusions: "Généralités\n- L’accès — cour\nDélai d’exécution : Après l’accord",
    }).replace(/&#x27;|&apos;/g, "'");
    for (const text of ["Pose - l'appareil", "L'atelier - client", "Bâtiment - cour", "Rue de l'Église", "L'accès - cour", "Après l'accord"]) {
      expect(html).toContain(text);
    }
  });
  it("réutilise le format des quantités et conserve toutes les lignes dans le HTML initial", () => {
    const rows = Array.from({ length: 160 }, (_, index) => ({
      item: createEstimateItem({ title: "Tube <EF> " + index, quantity: 1.23456 }),
      depth: 1,
    }));
    const props = {
      rows, numberingById: {}, sectionTotalsById: {}, lineSplitsById: {}, lineUnitPriceHtById: {},
      currency: "EUR", layout: ESTIMATE_PDF_PRESETS.client_detailed,
    } as const;
    const formats = vi.spyOn(Intl, "NumberFormat");
    try {
      const html = renderToStaticMarkup(prepareDocumentTable(props).body);
      expect(html.match(/<tr /g)).toHaveLength(rows.length);
      expect(html).toContain("Tube &lt;EF&gt; 159");
      expect(html).toContain("1,235");
      expect(formats.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      formats.mockRestore();
    }
  });

  it("met la mention avant la désignation dans l'aperçu, sans répéter la mention importée", () => {
    const { items, version } = frozenV3ExportDocument([
      { title: "POSE SEULE—Ballon", metadata: {} },
      { title: "PM - Réservation", metadata: {}, pricing_status: "for_memory" },
      { title: "Levage", metadata: {}, pricing_status: "out_of_scope" },
      { title: "Robinet, socle hors lot", metadata: {} },
      { title: "FOURNITURE SEULE - Tube P235TR1", metadata: {} },
    ]);
    items[1].line_nature = "pose_only";
    const markup = renderEstimateDocument(items, {
      v3Version: version as EstimateDocumentProps["v3Version"],
      layout: { ...ESTIMATE_PDF_PRESETS.client_detailed, priceMode: "fo_mo_and_total" },
    });
    const text = markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("POSE SEULE Ballon");
    expect(text).toContain("POUR MÉMOIRE Réservation 2 u -");
    expect(text).toContain("HORS LOT Levage 2 u -");
    expect(text).toContain("Robinet, socle hors lot");
    expect(text).toContain("FOURNITURE SEULE Tube P235TR1");
    expect(text.match(/FOURNITURE SEULE/g)).toHaveLength(1);
    expect(markup).toContain("<strong>P235TR1</strong>");
    expect(text.match(/POSE SEULE|POUR MÉMOIRE|HORS LOT/g)).toEqual(["POSE SEULE", "POUR MÉMOIRE", "HORS LOT"]);
  });

  it("affiche Inclus pour un kit entièrement inclus même dans un aperçu limité aux sections", () => {
    const { items, version } = frozenV3ExportDocument([
      { title: "Accessoire masqué", metadata: {}, pricing_status: "included" },
    ]);
    items[0].source_metadata = { kit_metier: true };
    const html = renderEstimateDocument(items, {
      v3Version: version as EstimateDocumentProps["v3Version"],
      layout: { ...ESTIMATE_PDF_PRESETS.client_detailed, detailLevel: 1, priceMode: "fo_mo_and_total" },
    });
    const row = findTableRowMarkup(html, "ARMY lot");
    expect(row).toContain("Inclus");
    expect(row).not.toContain("0,00");
    expect(html).not.toContain("Accessoire masqué");
  });

  it("ne transmet que le contenu visible après filtrage des kits et des colonnes", () => {
    const kit = createSection({ id: "kit", title: "Réseau", source_metadata: { kit_metier: true } });
    const child = createEstimateItem({ id: "child", title: "interne", parent_id: kit.id });
    const line = createEstimateItem({
      id: "identifiant-interne", source_metadata: { annexe: "hors-document" },
      quantity: 4, pu_ht_cents: 500, line_total_ht_cents: 2000, title: "Essais",
    });
    const result = prepareDocumentTable({
      rows: [{ item: kit, depth: 0 }, { item: child, depth: 1 }, { item: line, depth: 0 }],
      layout: { ...ESTIMATE_PDF_PRESETS.client_detailed, priceMode: "total_only", showSectionSubtotals: false, showNumbering: false },
      numberingById: { kit: "invisible" }, lineUnitPriceHtById: {}, lineSplitsById: {},
      sectionTotalsById: {
        kit: { totalHtCents: 3500, totalTtcCents: 4200, foTotalCents: 3000, moTotalCents: 500,
          moAtelierTotalCents: 0, moChantierTotalCents: 500 },
      },
      currency: "EUR",
    });
    const serialized = JSON.stringify(result.body.props);
    expect(serialized).not.toMatch(/interne|hors-document|invisible|tenant_id|pu_ht_cents/);
    expect(serialized).toContain(formatCurrency(3500, "EUR"));
    expect(serialized).toContain(formatCurrency(2000, "EUR"));
    expect(serialized).not.toContain('"' + formatCurrency(500, "EUR") + '"');
    expect(serialized.length).toBeLessThan(512);
  });

  it("partage le retrait des lignes et conserve les changements de niveau dans chaque groupe", () => {
    const rows: DocumentRowText[] = Array.from({ length: 34 }, (_, index) => ({
      kind: "line", depth: index < 32 ? 2 : 1, title: `Ligne <${index}>`, prices: ["1,00 €"],
      quantity: "1", unit: "m", total: "1,00 €",
    }));
    rows[1] = { kind: "section", depth: 0, number: "1", title: "Lot", prices: ["-"], total: null };
    rows[2].depth = 0;
    rows[33].depth = 3;
    const table = (grouped: boolean) => renderToStaticMarkup(createElement(EstimateDocumentRows, {
      rows: documentColumns(rows), density: "compact", grouped,
    }));
    const grouped = table(true);
    expect(grouped.match(/--line-inset:\d+px/g)).toEqual([
      "--line-inset:32px", "--line-inset:0px", "--line-inset:16px", "--line-inset:48px",
    ]);
    expect(grouped.match(/data-document-section=/g)).toHaveLength(1);
    expect(grouped.match(/role="row"/g)).toHaveLength(34);
    expect(grouped.match(/role="cell"/g)).toHaveLength(34 * 5);
    expect(grouped).toContain("Ligne &lt;33&gt;");
    expect(grouped.replace(/<[^>]*>/g, "")).toEqual(table(false).replace(/<[^>]*>/g, ""));
  });

  it.each([255, 256, 257])("garde les %i lignes dans l’ordre et la copie imprimable en un seul groupe", (count) => {
    const items = Array.from({ length: count }, (_, index) => createEstimateItem({
      position: index + 1,
      title: `Élément #${index}`,
      unit_price_ht_cents: index === count - 1 ? 2_147_483_647 : 0,
      pu_ht_cents: index === count - 1 ? 2_147_483_647 : 0,
      line_total_ht_cents: index === count - 1 ? 2_147_483_647 : 0,
      line_total_ttc_cents: index === count - 1 ? 2_147_483_647 : 0,
      tax_rate_bp: 0,
    }));
    const preview = renderEstimateDocument(items);
    const screen = renderEstimateDocument(items, { deferOffscreenRows: true });
    const readTable = (html: string) => html.split('aria-label="Lignes du devis"')[1].split("</table>")[0];
    const printed = readTable(preview);
    const opened = readTable(screen);
    expect(printed.match(/<tbody/g)).toHaveLength(1);
    expect(printed).not.toContain("--lines:");
    expect(opened.match(/<tbody/g)).toHaveLength(count < 256 ? 1 : Math.ceil(count / 32));
    expect(opened.match(/<thead/g)).toHaveLength(1);
    expect(opened.match(/Élément #\d+/g)).toEqual(items.map(item => item.title));
    expect(opened.match(/<td[^>]*>[^<]*<\/td>/g)).toEqual(printed.match(/<td[^>]*>[^<]*<\/td>/g));
    expect(opened).toContain(formatCurrency(2_147_483_647, "EUR"));
    if (count < 256) {
      expect(screen).toEqual(preview);
    } else {
      expect(opened).toContain(`--lines:${count % 32 || 32}`);
      expect(opened).toContain(`--price-length:${formatCurrency(2_147_483_647, "EUR").length}`);
    }
  });

  it.each([255, 257])("livre les %i lignes v3 en HTML, sans répéter les en-têtes", (count) => {
    const items = Array.from({ length: count }, (_, index) => createEstimateItem({
      title: `Repère #${index}`,
      pu_ht_cents: index === 120 ? 2_147_483_647 : null,
      line_total_ht_cents: index === count - 1 ? -2_147_483_647 : null,
    }));
    const html = renderToStaticMarkup(createElement(EstimateV3DraftSummary, {
      currency: "EUR",
      items: [createSection(), ...items],
    }));
    const groups = html.split("<tbody").slice(1);
    expect(groups.length).toBe(count < 256 ? 1 : 9);
    expect(html.match(/<thead/g)).toHaveLength(1);
    expect(Array.from(html.matchAll(/scope="row" role="rowheader">([^<]+)</g), (match) => match[1]))
      .toEqual(items.map((item) => item.title));
    expect(html).toContain(formatCurrency(2_147_483_647, "EUR"));
    expect(html).toContain(formatCurrency(-2_147_483_647, "EUR"));
    if (count < 256) {
      expect(html).not.toContain('role="region"');
    } else {
      expect(html).toContain('role="region" aria-label="Lignes du devis" tabindex="0"');
      expect(groups.at(-1)).toContain("--lines:1");
      expect(html).toContain(`--total-length:${formatCurrency(-2_147_483_647, "EUR").length}`);
    }
  });

  it("affiche les montants v3 enregistrés, le statut et les valeurs manquantes", () => {
    const html = renderToStaticMarkup(createElement(EstimateV3DraftSummary, {
      currency: "EUR",
      items: [
        createSection(),
        createEstimateItem({ title: "Essai & mesure", quantity: 2, unit_code: "m", pu_ht_cents: 1010, line_total_ht_cents: 2020 }),
        createEstimateItem({ title: "À revoir", pricing_status: "not_priced", quantity: null, pu_ht_cents: null, line_total_ht_cents: null }),
      ],
    }));
    expect(html).not.toContain("Section test");
    expect(html).toContain("Essai &amp; mesure");
    expect(html).toContain('data-label="PU HT">' + formatCurrency(1010, "EUR"));
    expect(html).toContain('data-label="Net HT">' + formatCurrency(2020, "EUR"));
    expect(html).toContain('data-label="Net HT">-');
    expect(html).toContain('data-label="Statut">Non chiffrée');
    expect(html).toContain('data-label="TVA">20 %');
  });
});
