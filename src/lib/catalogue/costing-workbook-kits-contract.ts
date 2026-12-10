import { z } from "zod";

import { COSTING_WORKBOOK_MAX_ROWS } from "@/lib/catalogue/costing-workbook-contract";

/**
 * Contract of POST /api/catalogue/workbook-import/kits: the kits of the costing workbook (« Kits », « Kits_Lignes »,
 * costing-workbook-kits.ts) as ouvrages of the estimate library. `confirm: false` is the preview, nothing written;
 * the confirmation carries the preview's token and the same labour roles, and creates the ouvrages the preview
 * proposed. An empty header left by this import is resumed. Other ouvrages already bearing a kit code are left as is.
 */

const cellSchema = z.union([z.string().max(4000), z.number(), z.boolean(), z.null()]);
const sheetRowsSchema = z.array(z.array(cellSchema).max(60)).max(COSTING_WORKBOOK_MAX_ROWS);

export const costingWorkbookKitsSchema = z.object({
  kits: sheetRowsSchema.min(1).describe("Lignes de l’onglet « Kits », depuis A1."),
  kit_lines: sheetRowsSchema.min(1).describe("Lignes de l’onglet « Kits_Lignes », depuis A1."),
  /** For a workbook labour type (« Type MO »), the user's labour role its hours are paid at; null: none. */
  labor_roles: z.array(z.object({ labor_type: z.string().min(1).max(50), labor_role_id: z.uuid().nullable() }).strict())
    .max(100).optional(),
  confirm: z.boolean(),
  preview_token: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  source_name: z.string().max(255).optional(),
}).strict().refine((input) => !input.confirm || Boolean(input.preview_token), {
  path: ["preview_token"],
  message: "Vérifiez l’aperçu avant de confirmer.",
});

export type CostingWorkbookKitsInput = z.infer<typeof costingWorkbookKitsSchema>;

const sheetSchema = z.enum(["Kits", "Kits_Lignes"]);

export const costingWorkbookKitReasonSchema = z.enum([
  // The reading.
  "kit_without_lines",
  "too_many_lines",
  "duplicate_kit",
  "line_without_kit",
  "quantity_unreadable",
  "number_unreadable",
  // The library.
  "name_taken",
  "write_failed",
]);

export type CostingWorkbookKitReason = z.infer<typeof costingWorkbookKitReasonSchema>;

export const costingWorkbookKitsReportSchema = z.object({
  confirmed: z.boolean(),
  preview_token: z.string().nullable(),
  /** Ouvrages to create (preview), and created (confirmed). */
  to_create: z.number().int().nonnegative(),
  created: z.number().int().nonnegative(),
  /** Kits whose code an ouvrage of the company already bears: left as they are. */
  already_in_library: z.number().int().nonnegative(),
  /** Lines of the ouvrages to create. */
  lines: z.number().int().nonnegative(),
  missing_headers: z.array(z.object({ sheet: sheetSchema, headers: z.array(z.string()) })),
  proposed: z.array(z.object({
    row: z.number().int().positive(),
    code: z.string(),
    name: z.string(),
    /** The kit's name was taken by another ouvrage: its code was added to it. */
    renamed: z.boolean(),
    lines: z.number().int().positive(),
    /** Lines whose component the catalogue does not hold: kept, without their article. */
    unresolved_lines: z.number().int().nonnegative(),
  })),
  not_imported: z.array(z.object({
    sheet: sheetSchema,
    row: z.number().int().positive(),
    kit_code: z.string().nullable(),
    reason: costingWorkbookKitReasonSchema,
    value: z.string().nullable(),
  })),
  /** Workbook codes of components the active catalogue does not hold (or holds several times). */
  unresolved_components: z.array(z.object({ code: z.string(), lines: z.number().int().positive(), ambiguous: z.boolean() })),
  /** Labour types of the lines, and the role each is paid at. */
  labor_types: z.array(z.object({
    code: z.string(),
    lines: z.number().int().positive(),
    labor_role_id: z.string().nullable(),
    matched_by: z.enum(["name", "choice", "none"]),
  })),
  /** The user's active labour roles, to choose from. */
  labor_roles: z.array(z.object({ id: z.string(), name: z.string() })),
  /** Supply types of the lines the company has no supply type for (by code): the lines are kept without one. */
  supply_types_unmatched: z.array(z.object({ code: z.string(), lines: z.number().int().positive() })),
  /**
   * Lines whose hours for their quantity do not fit three decimals: rounded, each keeping its workbook hours per unit
   * (source_metadata.hours_per_unit), which an engine 3 estimate takes; with a zero quantity, the hours are lost.
   */
  hours_inexact: z.array(z.object({
    kit_code: z.string(), row: z.number().int().positive(), title: z.string(),
    quantity: z.number(), hours_per_unit: z.number(), h_mo: z.number(),
  })),
  /** Lines whose supply cost was finer than a cent, rounded; free lines (no article) without a supply cost. */
  rounded_prices: z.number().int().nonnegative(),
  lines_without_price: z.number().int().nonnegative(),
  /** Lines linked to their article: priced at its current reference price, which they follow in the library. */
  linked_lines: z.number().int().nonnegative(),
  /** Linked lines whose workbook PR FO differs from their article's reference price (kept in source_metadata). */
  linked_price_differs: z.number().int().nonnegative(),
  /** Linked articles without reference price, and their lines: priced 0 until a reference price is validated. */
  linked_without_reference_price: z.object({
    articles: z.number().int().nonnegative(),
    lines: z.number().int().nonnegative(),
  }),
});

export type CostingWorkbookKitsReport = z.infer<typeof costingWorkbookKitsReportSchema>;
