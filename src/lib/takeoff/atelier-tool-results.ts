import { z } from "zod";
import { auditSummary } from "./item-audit";

// Only facts available to the page. A reference issued inside a review is opaque,
// valid for that view alone. Neither a storage URL nor the underlying item is part of the proof.
const error = z.strictObject({ erreur: z.string().min(1) });
const quantity = z.number().nullable();
const identity = { poste: z.string(), libelle: z.string() };
const facts = {
  ...identity, unite: z.string().nullable(), uniteMesure: z.string().optional(), uniteRetenu: z.string().optional(),
  dpgf: quantity, mesure: quantity, retenu: quantity,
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

const count = z.int().nonnegative();
export const takeoffToolResults = {
  lire_contexte_metre: z.union([
    z.strictObject({
      affaire: z.string().nullable(), vue: z.enum(["tableau", "detail", "revue", "atelier"]),
      portee: z.enum(["affaire", "plan"]), lots: z.array(z.string()).max(4), autresLots: count, filtreEcarts: z.boolean(),
      totalVue: count.nullable(), premiereLigne: z.int().positive().nullable(), lignesChargees: count.nullable(),
      selection: count.nullable(), libellePoste: z.string().nullable(), lotPoste: z.string().nullable(),
      feuille: sheet.nullable(), actions: z.array(z.string()),
    }),
    error,
  ]),
  auditer_metre: z.union([
    auditSummary.extend({ portee: z.enum(["affaire", "lot"]), section: z.string().nullable() }),
    error,
  ]),
  filtrer_ecarts_metre: z.union([
    z.strictObject({ section: z.string().nullable(), total: z.int().nonnegative(), lignes: z.array(row).max(8), autres: z.int().nonnegative(),
      portee: z.enum(["vue", "lot", "affaire"]), tri: z.enum(["liste", "ecart_pct"]),
      restants: z.int().nonnegative(), suivant: z.string().nullable(), avertissement: z.string().optional(),
    }),
    error,
  ]),
  lister_preuves_poste: z.union([
    z.strictObject({
      poste: z.string(), mesure: quantity, unite: z.string().nullable(), partiel: z.boolean(),
      total: z.int().nonnegative(), suivant: z.int().nonnegative().nullable(),
      preuves: z.array(z.strictObject({
        preuve: z.string().nullable(), plan: z.string().nullable(), indice: z.string().nullable(), page: z.int().positive().nullable(),
        role: z.enum(["contribution", "indice", "alternative"]), quantite: z.number(), unite: z.string(),
        exclue: z.boolean(), traceVectoriel: z.boolean(),
      })),
    }),
    error,
  ]),
  ouvrir_preuve_ecart: z.union([
    z.strictObject({ ...detail, plan: sheet }),
    z.strictObject({ ...detail, plan: z.null(), planIndisponible: z.string().min(1) }),
    error,
  ]),
};
