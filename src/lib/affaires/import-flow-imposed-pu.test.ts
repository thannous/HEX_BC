import { describe, expect, it } from "vitest";

import {
  importRequiresPreview,
  normalizeMappedRowsForEstimateCreation,
  type ImportFlowLineValuesContext,
} from "@/lib/affaires/import-flow";
import { toRpcImportItems } from "@/lib/affaires/import-flow-server";
import { readImportedReserveMark } from "@/lib/estimates/offer-choice";
import { attachImportRowStructure } from "@/lib/imports/payload";
import { analyzeImportStructure } from "@/lib/imports/structure";
import { guessTargetFieldFromColumn } from "@/lib/mappings/server";

// « PU de vente imposé HT » : les PU de vente établis hors de l'outil entrent comme PU imposés du moteur 3.
// Données fictives.
const V3_PREVIEW: ImportFlowLineValuesContext = {
  marginMultiplier: 1,
  defaultTaxRateBp: 2000,
  entry: "preview",
  engine: 3,
  saleCoefficientFo: 1.3,
  saleCoefficientMo: 1.2,
};

function row(id: string, rowIndex: number, mapped: Record<string, unknown>) {
  return { id, payload: { row_index: rowIndex, mapped_row: { designation: `Poste ${id}`, ...mapped } } };
}

const IMPOSED_ROWS = [
  // ⌈12,5 × 174,59 €⌋ = 2 182,38 € (demi-centime arrondi au-dessus, par le moteur).
  row("L1", 1, { quantity: "12,5", unit: "ml", imposed_pu_ht: "174,59" }),
  row("L2", 2, { quantity: 3, unit: "u", imposed_pu_ht: 1250 }),
  // ⌈0,333 × 19,99 €⌋ = 6,66 €.
  row("L3", 3, { quantity: "0,333", unit: "m2", imposed_pu_ht: "19,99" }),
  row("L4", 4, { quantity: 1, unit: "ens", imposed_pu_ht: "1 234,56 €" }),
];
const EXPECTED_IMPOSED_TOTAL_CENTS = 218_238 + 375_000 + 666 + 123_456;

const OTHER_ROWS = [
  row("E1", 5, { quantity: 2, unit: "u", imposed_pu_ht: "" }),
  // Cellule absente du fichier : la clé manque sur cette ligne seulement.
  row("E2", 6, { quantity: 2, unit: "u" }),
  row("Z1", 7, { quantity: 4, unit: "u", imposed_pu_ht: 0 }),
  row("Z2", 8, { quantity: 4, unit: "u", imposed_pu_ht: "0,00" }),
  row("R1", 9, { quantity: 1, unit: "ens", imposed_pu_ht: "Réserve" }),
  row("M1", 10, { quantity: 1, unit: "u", imposed_pu_ht: "PM" }),
  row("U1", 11, { quantity: 1, unit: "HL", imposed_pu_ht: 50 }),
  row("X1", 12, { quantity: 1, unit: "u", imposed_pu_ht: "à voir" }),
  // Réserve écrite dans les notes d'une ligne sans PU ; une ligne chiffrée « sous réserve » reste chiffrée.
  row("R2", 14, { quantity: 1, unit: "ens", imposed_pu_ht: "", notes: "Réserve : attente du relevé" }),
  row("P9", 15, { quantity: 1, unit: "ens", imposed_pu_ht: 100, notes: "Sous réserve d'accès" }),
  // L'unité donne déjà le statut : la cellule de PU n'est pas lue.
  row("X2", 13, { quantity: 1, unit: "SO", imposed_pu_ht: "à voir" }),
];

function lineById(result: ReturnType<typeof normalizeMappedRowsForEstimateCreation>, id: string) {
  const line = result.validLines.find((candidate) => candidate.mappedRowId === id);
  if (!line) throw new Error(`ligne ${id} absente`);
  return line;
}

describe("PU de vente imposé HT à l'import (moteur 3)", () => {
  it("impose chaque PU au centime et totalise les lignes par le moteur", () => {
    const result = normalizeMappedRowsForEstimateCreation(IMPOSED_ROWS, V3_PREVIEW);

    expect(result.validLines.map((line) => [line.mappedRowId, line.pricingStatus, line.imposedPuHtCents,
      line.puHtCents, line.lineTotalHtCents])).toEqual([
      ["L1", "priced", 17_459, 17_459, 218_238],
      ["L2", "priced", 125_000, 125_000, 375_000],
      ["L3", "priced", 1_999, 1_999, 666],
      ["L4", "priced", 123_456, 123_456, 123_456],
    ]);
    expect(result.imposedPu).toEqual({
      imposedLines: 4,
      imposedTotalHtCents: EXPECTED_IMPOSED_TOTAL_CENTS,
      withoutPuLines: 0,
      zeroPuLines: 0,
      zeroPuRows: [],
      reserveLines: 0,
      reserveRows: [],
      statusLines: 0,
    });
    // Sans prix fourniture, une ligne à PU imposé n'est pas une ligne à 0 €.
    expect(result.zeroPriceRows).toBe(0);
    expect(toRpcImportItems(result.validItems).map((item) => item.item_type === "line" && item.imposed_pu_ht_cents))
      .toEqual([17_459, 125_000, 1_999, 123_456]);
  });

  it("laisse « Non chiffrée » une ligne sans PU, à PU 0 ou en réserve, et nomme les zéros et les réserves", () => {
    const result = normalizeMappedRowsForEstimateCreation([...IMPOSED_ROWS, ...OTHER_ROWS], V3_PREVIEW);

    expect(["E1", "E2", "Z1", "Z2", "R1", "R2", "P9", "M1", "U1", "X2"].map((id) => {
      const line = lineById(result, id);
      return [id, line.pricingStatus, line.imposedPuHtCents ?? null, line.lineTotalHtCents];
    })).toEqual([
      ["E1", "not_priced", null, 0],
      ["E2", "not_priced", null, 0],
      ["Z1", "not_priced", null, 0],
      ["Z2", "not_priced", null, 0],
      ["R1", "not_priced", null, 0],
      ["R2", "not_priced", null, 0],
      ["P9", "priced", 10_000, 10_000],
      ["M1", "for_memory", null, 0],
      ["U1", "out_of_scope", null, 0],
      ["X2", "not_applicable", null, 0],
    ]);
    expect(result.invalidLines).toEqual([{ mappedRowId: "X1", rowIndex: 12, reason: "invalid_imposed_pu" }]);
    expect(result.imposedPu).toEqual({
      imposedLines: 5,
      imposedTotalHtCents: EXPECTED_IMPOSED_TOTAL_CENTS + 10_000,
      withoutPuLines: 4,
      zeroPuLines: 2,
      zeroPuRows: [{ rowIndex: 7, title: "Poste Z1" }, { rowIndex: 8, title: "Poste Z2" }],
      reserveLines: 2,
      reserveRows: [{ rowIndex: 9, title: "Poste R1" }, { rowIndex: 14, title: "Poste R2" }],
      statusLines: 3,
    });
    // Le total des lignes créées est celui des seuls PU imposés.
    expect(result.validLines.reduce((sum, line) => sum + line.lineTotalHtCents, 0))
      .toBe(EXPECTED_IMPOSED_TOTAL_CENTS + 10_000);
    const payload = toRpcImportItems(result.validItems);
    expect(payload.filter((item) => item.item_type === "line" && "imposed_pu_ht_cents" in item)).toHaveLength(5);
  });

  // Recette : la structure et la confirmation annonçaient toutes les lignes « à 0 € » quand l'aperçu détaillé comptait
  // des PU imposés et des lignes sans PU. Le résumé de structure classe chaque ligne comme la création.
  it("annonce dans la structure les lignes « Non chiffrée » de la création, et aucune ligne à 0 €", () => {
    const rows = [...IMPOSED_ROWS, ...OTHER_ROWS];
    const created = normalizeMappedRowsForEstimateCreation(rows, V3_PREVIEW);
    const structure = (mapped: (row: (typeof rows)[number]) => Record<string, unknown>) => analyzeImportStructure(
      rows.map((source) => ({ id: source.id, rowIndex: source.payload.row_index, rawRow: {}, mappedRow: mapped(source) })));

    const imposed = structure((source) => source.payload.mapped_row).summary;
    expect(imposed).toMatchObject({ zero_price_rows: 0, not_priced_rows: 6 });
    expect(imposed.not_priced_rows).toBe((created.imposedPu?.withoutPuLines ?? 0) + (created.imposedPu?.reserveLines ?? 0));
    expect(created.zeroPriceRows).toBe(0);

    // Sans la colonne, une ligne sans prix reste annoncée à 0 €, comme avant.
    const withoutColumn = structure((source) => Object.fromEntries(
      Object.entries(source.payload.mapped_row).filter(([key]) => key !== "imposed_pu_ht"))).summary;
    expect(withoutColumn).toMatchObject({ zero_price_rows: rows.length, not_priced_rows: 0 });
  });

  it("garde ligne une désignation en gras qui porte une quantité et un PU imposé, à l'aperçu comme à la confirmation", () => {
    const boldRow = (id: string, rowIndex: number, mapped: Record<string, unknown>) => {
      const source = row(id, rowIndex, mapped);
      const title = source.payload.mapped_row.designation;
      return { id, payload: { ...source.payload, raw_row: attachImportRowStructure({ Désignation: title }, {
        sheet_name: "DPGF", source_row_number: rowIndex + 1, bold_columns: ["Désignation"], merged_columns: [],
        outline_level: null, column_order: ["Désignation"] }) } };
    };
    const rows = [
      boldRow("T1", 1, { designation: "Lot plomberie", quantity: null, unit: null, imposed_pu_ht: "" }),
      boldRow("B1", 2, { quantity: 2, unit: "u", imposed_pu_ht: "120,00" }),
    ];
    // Aperçu de la structure : seul le vrai titre est proposé en section.
    const preview = analyzeImportStructure(rows.map((source) => ({ id: source.id, rowIndex: source.payload.row_index,
      rawRow: source.payload.raw_row, mappedRow: source.payload.mapped_row })));
    expect(preview.candidates.map((candidate) => [candidate.row_index, candidate.suggested_kind])).toEqual([[1, "section"]]);
    // Confirmation : la création détecte la structure et garde la ligne, sa quantité et ses 240 €.
    const created = normalizeMappedRowsForEstimateCreation(rows, V3_PREVIEW, { detectStructure: true });
    expect(created.validSections.map((section) => section.mappedRowId)).toEqual(["T1"]);
    expect(lineById(created, "B1")).toMatchObject({ quantity: 2 });
    expect(created.imposedPu).toMatchObject({ imposedLines: 1, imposedTotalHtCents: 24_000 });
  });

  it("garde la réserve du fichier identifiable sur la ligne créée", () => {
    const result = normalizeMappedRowsForEstimateCreation([...IMPOSED_ROWS, ...OTHER_ROWS], V3_PREVIEW);
    const reserve = lineById(result, "R1");

    expect(reserve.sourceMetadata).toMatchObject({ dpgf_reserve: true, dpgf_reserve_text: "Réserve" });
    expect(lineById(result, "R2").sourceMetadata).toMatchObject({ dpgf_reserve: true,
      dpgf_reserve_text: "Réserve : attente du relevé" });
    expect(lineById(result, "E1").sourceMetadata).not.toHaveProperty("dpgf_reserve");
    expect(lineById(result, "P9").sourceMetadata).not.toHaveProperty("dpgf_reserve");
    // Dans l'éditeur : « Réserve du fichier » tant que la réserve écrite n'est pas déclarée.
    const stored = { item_type: "line", pricing_status: reserve.pricingStatus, source_metadata: reserve.sourceMetadata };
    expect(readImportedReserveMark(stored)).toBe("Réserve");
    expect(readImportedReserveMark({ ...stored, pricing_status: "priced" })).toBeNull();
    expect(readImportedReserveMark({ ...stored, offer_choice: {
      kind: "reserve", basis: "private_estimate", code: "pending_survey", note: "Relevé du local technique à faire",
      decided_by: "66666666-6666-4666-8666-666666666666", decided_at: "2026-12-09T08:00:00.000Z",
    } })).toBeNull();
  });

  it("ne lit une réserve que sur le mot entier « réserve » ou « sous réserve »", () => {
    const result = normalizeMappedRowsForEstimateCreation([
      row("W1", 1, { designation: "Réservoir tampon de 500 litres", quantity: 1, unit: "u", imposed_pu_ht: "",
        notes: "Réservoir tampon de 500 litres" }),
      row("W2", 2, { quantity: 1, unit: "u", imposed_pu_ht: "Réservoir" }),
      row("W3", 3, { quantity: 1, unit: "u", imposed_pu_ht: "RESERVE." }),
      row("W4", 4, { quantity: 1, unit: "u", imposed_pu_ht: "", notes: "Sous réserve, relevé à faire" }),
    ], V3_PREVIEW);

    // « Réservoir » sans PU : une ligne sans PU, sans trace de réserve ; dans la cellule de PU, un PU illisible.
    expect(lineById(result, "W1")).toMatchObject({ pricingStatus: "not_priced" });
    expect(lineById(result, "W1").sourceMetadata).not.toHaveProperty("dpgf_reserve");
    expect(result.invalidLines).toEqual([{ mappedRowId: "W2", rowIndex: 2, reason: "invalid_imposed_pu" }]);
    expect(lineById(result, "W3").sourceMetadata).toMatchObject({ dpgf_reserve: true, dpgf_reserve_text: "RESERVE." });
    expect(lineById(result, "W4").sourceMetadata).toMatchObject({ dpgf_reserve: true });
    expect(result.imposedPu).toMatchObject({ withoutPuLines: 1, reserveLines: 2,
      reserveRows: [{ rowIndex: 3, title: "Poste W3" }, { rowIndex: 4, title: "Poste W4" }] });
  });

  it("donne la priorité à la réserve explicite du PU sur le statut de l'unité", () => {
    const result = normalizeMappedRowsForEstimateCreation([
      row("H1", 1, { quantity: 1, unit: "HL", imposed_pu_ht: "Réserve" }),
      // Une réserve des seules notes ne change pas un statut lu dans l'unité.
      row("H2", 2, { quantity: 1, unit: "HL", imposed_pu_ht: "", notes: "Réserve : hors marché ?" }),
    ], V3_PREVIEW);
    const [h1, h2] = toRpcImportItems(result.validItems);

    expect(h1).toMatchObject({ pricing_status: "not_priced", line_total_ht_cents: 0,
      source_metadata: { dpgf_reserve: true, dpgf_reserve_text: "Réserve" } });
    expect(h1).not.toHaveProperty("imposed_pu_ht_cents");
    expect(h2).toMatchObject({ pricing_status: "out_of_scope" });
    expect(h2?.source_metadata).not.toHaveProperty("dpgf_reserve");
    expect(result.imposedPu).toMatchObject({ reserveLines: 1, reserveRows: [{ rowIndex: 1, title: "Poste H1" }],
      statusLines: 1, withoutPuLines: 0 });
  });

  it("refuse la colonne hors de l'import avec aperçu (aucun PU imposé perdu en silence)", () => {
    const direct = normalizeMappedRowsForEstimateCreation(IMPOSED_ROWS, { ...V3_PREVIEW, entry: "direct" });

    expect(direct.validLines).toEqual([]);
    expect(direct.invalidLines.map((line) => line.reason)).toEqual(Array(4).fill("preview_required"));
    expect(importRequiresPreview(direct)).toBe(true);
  });

  it("sans la colonne, se comporte exactement comme avant", () => {
    const withoutColumn = [
      row("P1", 1, { quantity: 2, unit: "u", unit_price_ht: 10, control_unit_price: 13 }),
      row("P2", 2, { quantity: 1, unit: "u" }),
    ];
    const result = normalizeMappedRowsForEstimateCreation(withoutColumn, V3_PREVIEW);

    expect(result.imposedPu).toBeNull();
    expect(result.validLines.map((line) => [line.mappedRowId, line.pricingStatus, line.puHtCents, line.lineTotalHtCents]))
      .toEqual([["P1", "priced", 1_300, 2_600], ["P2", "priced", 0, 0]]);
    expect(result.validLines.every((line) => !("imposedPuHtCents" in line))).toBe(true);
    // Une ligne sans prix reste une ligne chiffrée à 0 €, comptée comme avant ; le contrôle reste un contrôle.
    expect(result.zeroPriceRows).toBe(1);
    expect(result.unitPriceChecks.map((check) => check.deltaCents)).toEqual([0]);
    expect(toRpcImportItems(result.validItems).some((item) => "imposed_pu_ht_cents" in item)).toBe(false);
    // Hors moteur 3 (confirmation du seul mappage), la colonne ne change rien aux lignes.
    const v1 = normalizeMappedRowsForEstimateCreation(IMPOSED_ROWS, { marginMultiplier: 1, defaultTaxRateBp: 2000,
      entry: "preview" });
    expect(v1.imposedPu).toBeNull();
    expect(v1.validLines.every((line) => !("imposedPuHtCents" in line))).toBe(true);
  });

  it("reconnaît un en-tête de PU imposé sans détourner « PU vente HT » du contrôle", () => {
    expect(["PU de vente imposé HT", "PU imposé", "Prix de vente imposé HT", "PU HT imposé (€)"]
      .map(guessTargetFieldFromColumn)).toEqual(Array(4).fill("imposed_pu_ht"));
    expect(["PU vente HT", "Prix unitaire", "Prix fourniture", "Total imposé"].map(guessTargetFieldFromColumn))
      .toEqual(["control_unit_price", "control_unit_price", "unit_price_ht", "total_ht"]);
  });
});
