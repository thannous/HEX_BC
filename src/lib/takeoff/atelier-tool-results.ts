import { z } from "zod";

// Only what the two browser tools already show. A reference issued inside a review is opaque,
// valid for that view alone. Neither a storage URL nor the underlying item is part of the proof.
const error = z.strictObject({ erreur: z.string().min(1) });
const quantity = z.number().nullable();
const identity = { poste: z.string(), libelle: z.string() };
const facts = {
  ...identity, unite: z.string().nullable(), dpgf: quantity, mesure: quantity, retenu: quantity,
  ecart: quantity, ecartPct: quantity, dontLiaisonsVerticales: z.number().optional(),
};
const row = z.union([
  z.strictObject({ ...facts, plan: z.boolean() }),
  // During a reload, never mix the previous figures with the current line.
  z.strictObject({
    ...identity, etat: z.string(), unite: z.null(), dpgf: z.null(), mesure: z.null(), retenu: z.null(),
    ecart: z.null(), ecartPct: z.null(), plan: z.null(),
  }),
]);
// Keep the plan quantity numeric ("mesure"). A confirmation and its checks are separate from that reading.
const detail = {
  ...facts, refDpgf: z.string().optional(), decisionIndisponible: z.string().optional(),
  gestes: z.array(z.string()).optional(),
  retention: z.strictObject({
    quantite: quantity, unite: z.string().nullable(), revision: z.string(),
    controles_manuels: z.array(z.string()), justification_requise: z.boolean(),
  }).optional(),
};
const sheet = z.strictObject({ nom: z.string().nullable(), page: z.int().positive(), affiche: z.boolean() });

export const takeoffToolResults = {
  filtrer_ecarts_metre: z.union([
    z.strictObject({ section: z.string().nullable(), total: z.int().nonnegative(), lignes: z.array(row).max(8), autres: z.int().nonnegative() }),
    error,
  ]),
  ouvrir_preuve_ecart: z.union([
    z.strictObject({ ...detail, plan: sheet }),
    z.strictObject({ ...detail, plan: z.null(), planIndisponible: z.string().min(1) }),
    error,
  ]),
};
