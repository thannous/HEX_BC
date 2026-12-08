import { z } from "zod";

import { estimateStatusReasonInputSchema } from "@/lib/estimates/status-reason";
import { ESTIMATE_LINE_PRICING_STATUSES } from "@/lib/units/normalize";

/**
 * Lot 2, sous-lot 2.5 - champs d'API du moteur 3 (conception D3 à D9, §6.2), partagés par
 * `schemas.ts` (création de version, réglages, lignes, lot) et par le registre OpenAPI. Un champ
 * absent du schéma Zod serait retiré en silence (V3P-04) : chaque colonne de saisie v3 est ici.
 */

function hasAtMostDecimals(value: number, scale: number) {
  const scaled = value * 10 ** scale;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

/** L'attente est vérifiée par la création avant toute écriture. */
export const expectedCalcEngineVersionSchema = z
  .number()
  .int()
  .describe("Envoyer 3. Une valeur différente ou absente entraîne un refus 409 CONTEXT_CHANGED avant toute écriture.");

/** Coefficient de vente `numeric(8,4)` dans ]0 ; 10] (D5). */
export const saleCoefficientSchema = z
  .number()
  .finite("Nombre invalide.")
  .gt(0, "Doit être > 0.")
  .max(10, "Doit être <= 10.")
  .refine((value) => hasAtMostDecimals(value, 4), "4 décimales au plus.");

/** Heures par unité `numeric(12,4)`, ≥ 0 (D4). */
const hoursPerUnitSchema = z
  .number()
  .finite("Nombre invalide.")
  .min(0, "Doit être >= 0.")
  .max(99_999_999.9999, "Valeur trop grande.")
  .refine((value) => hasAtMostDecimals(value, 4), "4 décimales au plus.");

export const estimateLinePricingStatusSchema = z.enum(ESTIMATE_LINE_PRICING_STATUSES);

/** Colonnes de saisie d'une ligne v3 : refusées sur une v1 et sur une section (M4). */
export const v3LineItemFields = {
  unit_code: z.union([z.string().trim().max(64, "Unité trop longue."), z.null()]).optional(),
  pricing_status: estimateLinePricingStatusSchema.optional(),
  h_mo_per_unit: z.union([hoursPerUnitSchema, z.null()]).optional(),
  h_mo_atelier_per_unit: z.union([hoursPerUnitSchema, z.null()]).optional(),
  h_mo_chantier_per_unit: z.union([hoursPerUnitSchema, z.null()]).optional(),
  // TI-682, lot C: the internal reason of an exclusion, written with the status; null clears it.
  status_reason: estimateStatusReasonInputSchema.nullable().optional(),
  // Sale unit price imposed on a priced line (cents, ≥ 1); null returns to the computed PU.
  imposed_pu_ht_cents: z
    .number()
    .int("Centimes entiers attendus.")
    .min(1, "Doit être >= 1 centime.")
    .max(2_147_483_647, "Valeur trop grande.")
    .nullable()
    .optional()
    .describe("PU de vente HT imposé, en centimes. Remplace le PU calculé de la ligne chiffrée ; null revient au PU calculé."),
  // Set by the database alone (a line that has been « Non chiffrée »): refused as an input, never silently dropped.
  was_not_priced: z.never({ error: "« was_not_priced » est posé par la base : ce n'est pas une saisie." }).optional(),
  // TI-682, lot C, PR 4: the written reserve is declared by an administrator (…/items/{itemId}/offer-choice), never here.
  offer_choice: z.never({
    error: "La réserve écrite dans l'offre se déclare par un administrateur sur la ligne, pas par l'enregistrement du chiffrage.",
  }).optional(),
} as const;

/**
 * Coefficients de vente d'une v3 (D5), à la création comme aux réglages. À la création : absents = défauts de
 * la politique, lus par la RPC sous verrou ; réservés aux devis du moteur 3 (`ESTIMATE_ENGINE_COLUMN_NOT_SUPPORTED`).
 */
export const v3SaleCoefficientFields = {
  sale_coefficient_fo: saleCoefficientSchema.optional(),
  sale_coefficient_mo: saleCoefficientSchema.optional(),
} as const;

/** Réglages de version v3 (D5, D8). */
export const v3VersionSettingsFields = {
  ...v3SaleCoefficientFields,
  apply_tax_rate_to_lines: z
    .boolean()
    .optional()
    .describe("Moteur 3 : applique le taux de TVA de la version à toutes les lignes, dans la même sauvegarde."),
} as const;
