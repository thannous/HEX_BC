import { z } from "zod";

import { COSTING_WORKBOOK_MAX_ROWS } from "@/lib/catalogue/costing-workbook-contract";

/**
 * Contract of POST /api/catalogue/workbook-import/supplier-prices: the dated supplier prices of the costing workbook
 * (« Achats » and « Fournisseurs » sheets, costing-workbook-purchases.ts). The browser sends both sheets' rows, the
 * columns the reader reads only; `confirm: false` is the preview, nothing is written. The confirmation carries the
 * preview's token and writes exactly what the preview proposed, through the template import's transaction
 * (apply_product_price_template: supplier references and dated prices, scoped to the active company).
 */

const cellSchema = z.union([z.string().max(4000), z.number(), z.boolean(), z.null()]);
const sheetRowsSchema = z.array(z.array(cellSchema).max(60)).max(COSTING_WORKBOOK_MAX_ROWS);

export const costingWorkbookPurchasesSchema = z.object({
  purchases: sheetRowsSchema.optional().describe("Lignes de l’onglet « Achats », depuis A1."),
  supplier_prices: sheetRowsSchema.optional().describe("Lignes de l’onglet « Fournisseurs », depuis A1."),
  /** The workbook counts its dates from 1904 (an old Mac setting). */
  date1904: z.boolean().optional(),
  confirm: z.boolean(),
  preview_token: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  /** The file's name, written in each price's note so that the office knows where it came from. */
  source_name: z.string().max(255).optional(),
}).strict()
  .refine((input) => (input.purchases?.length ?? 0) + (input.supplier_prices?.length ?? 0) > 0, {
    path: ["purchases"],
    message: "Le classeur n’a ni onglet « Achats » ni onglet « Fournisseurs » à lire.",
  })
  .refine((input) => !input.confirm || Boolean(input.preview_token), {
    path: ["preview_token"],
    message: "Vérifiez l’aperçu avant de confirmer.",
  });

export type CostingWorkbookPurchasesInput = z.infer<typeof costingWorkbookPurchasesSchema>;

const sheetSchema = z.enum(["Achats", "Fournisseurs"]);
const slotSchema = z.enum(["current", "former_1", "former_2", "recorded", "previous"]);

export const costingWorkbookPurchaseReasonSchema = z.enum([
  // The reading (costing-workbook-purchases.ts).
  "price_unreadable",
  "price_zero",
  "price_below_cent",
  "date_missing",
  "date_unreadable",
  "currency_not_euro",
  "not_retained_by_workbook",
  // The supplier.
  "not_a_supplier",
  "supplier_not_found",
  "ambiguous_supplier",
  // The article.
  "article_not_found",
  "ambiguous_article",
  /** No « ID (nous) », and the supplier's reference names no article of the catalogue. */
  "supplier_reference_unknown",
  /** No « ID (nous) », and the supplier's reference names several articles. */
  "supplier_reference_ambiguous",
  /** No « ID (nous) » and no supplier reference to look the article up by. */
  "article_unidentified",
  // The catalogue.
  "reference_pending_review",
  "withdrawn_reference",
]);

export type CostingWorkbookPurchaseReason = z.infer<typeof costingWorkbookPurchaseReasonSchema>;

export const costingWorkbookPurchasesReportSchema = z.object({
  confirmed: z.boolean(),
  preview_token: z.string().nullable(),
  /** Prices to write (preview) and written (confirmed). */
  to_import: z.number().int().nonnegative(),
  imported: z.number().int().nonnegative(),
  /** Prices the catalogue already holds for this supplier, date and quantity: left as they are. */
  already_registered: z.number().int().nonnegative(),
  /** Prices given twice by the workbook for the same article, supplier and date: the first one is kept. */
  duplicates: z.number().int().nonnegative(),
  /** Sheets sent without the headers they are read by. */
  missing_headers: z.array(z.object({ sheet: sheetSchema, headers: z.array(z.string()) })),
  proposed: z.array(z.object({
    sheet: sheetSchema,
    row: z.number().int().positive(),
    slot: slotSchema,
    product_id: z.string(),
    /** The article's reference and designation in the catalogue. */
    article_reference: z.string(),
    designation: z.string(),
    /** How the article was found: its workbook code (« ID (nous) »), or the supplier's reference already recorded. */
    matched_by: z.enum(["workbook_code", "supplier_reference"]),
    supplier_id: z.string(),
    supplier_name: z.string(),
    supplier_sku: z.string().nullable(),
    unit_price_cents: z.number().int().positive(),
    /** The price as the workbook gives it, in euros, when it was finer than a cent and rounded. */
    rounded_from: z.number().nullable(),
    unit: z.string(),
    /** The article's unit, when the price is given in another one. */
    article_unit: z.string().nullable(),
    valid_from: z.string(),
    document: z.string().nullable(),
  })),
  not_imported: z.array(z.object({
    sheet: sheetSchema,
    row: z.number().int().positive(),
    slot: slotSchema,
    reason: costingWorkbookPurchaseReasonSchema,
    article_reference: z.string().nullable(),
    supplier_label: z.string(),
    supplier_sku: z.string().nullable(),
    /** What the cell says, or the workbook's remark. */
    value: z.string().nullable(),
  })),
  /** Supplier names the catalogue does not know, or knows several times: one fix each brings all their prices. */
  suppliers_to_resolve: z.array(z.object({
    label: z.string(),
    prices: z.number().int().positive(),
    reason: z.enum(["supplier_not_found", "ambiguous_supplier"]),
    candidates: z.array(z.object({ id: z.string(), label: z.string() })).max(20),
  })),
  /** Labels of a supplier column that name no supplier (« 1 », « Estimation interne »). */
  not_suppliers: z.array(z.object({ label: z.string(), prices: z.number().int().positive() })),
});

export type CostingWorkbookPurchasesReport = z.infer<typeof costingWorkbookPurchasesReportSchema>;
