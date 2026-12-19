import { z } from "zod";
import { auditSummary } from "./item-audit";
import { dimensionUnits } from "./sheet-dimension";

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
  z.strictObject({ ...facts, plan: z.boolean(), cotesAVerifier: z.int().positive().optional() }),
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
const metric = z.enum(dimensionUnits);
const controleCote = z.strictObject({ controle: z.uuid(), mesureFeuille: z.number().positive(), unite: metric }).optional();
const sheet = z.strictObject({ nom: z.string().nullable(), page: z.int().positive(), affiche: z.boolean() });

const cadrage = z.strictObject({ repere: z.uuid(), lecture: z.enum(["pdf", "vectorielle"]), zoom: z.number().positive() });
const count = z.int().nonnegative();
export const takeoffToolResults = {
  commander_plan_metre: z.union([
    z.strictObject({
      page: z.int().positive(), enregistre: z.literal(false), compte: z.literal(false),
      etat: z.enum(["apercu", "efface", "vue", "gomme_active", "gomme_quittee"]),
      forme: z.enum(["entourer", "encadrer", "losange"]).optional(), libelle: z.string().optional(),
      x: z.number().optional(), y: z.number().optional(), zoom: z.number().positive().optional(),
    }),
    error.extend({ total: count.optional(), choix: z.array(z.strictObject({
      occurrence: z.int().positive(), libelle: z.string(), x: z.number(), y: z.number(),
    })).max(8).optional() }),
  ]),
  cadrer_zone_plan: z.union([
    z.strictObject({ plan: sheet, cadrage, centre: z.strictObject({ x: z.number(), y: z.number() }) }),
    error,
  ]),
  comparer_cote_plan: z.union([
    z.strictObject({
      plan: z.string().nullable(), page: z.int().positive(), mesureFeuille: z.number().positive(), unite: metric,
      coteLue: z.number().positive(), uniteLue: metric, ecartCote: z.number(), constat: z.enum(["concordance", "ecart"]),
    }),
    error,
  ]),
  lire_contexte_metre: z.union([
    z.strictObject({
      affaire: z.string().nullable(), vue: z.enum(["tableau", "detail", "revue", "atelier"]),
      portee: z.enum(["affaire", "plan"]), lots: z.array(z.string()).max(4), autresLots: count, filtreEcarts: z.boolean(),
      totalVue: count.nullable(), premiereLigne: z.int().positive().nullable(), lignesChargees: count.nullable(),
      selection: count.nullable(), libellePoste: z.string().nullable(), lotPoste: z.string().nullable(),
      feuille: sheet.nullable(), commandePlan: z.uuid().optional(), controleCote, cadrage: cadrage.optional(), actions: z.array(z.string()),
    }),
    error,
  ]),
  auditer_metre: z.union([
    auditSummary.extend({ portee: z.enum(["affaire", "lot"]), section: z.string().nullable() }),
    error,
  ]),
  filtrer_ecarts_metre: z.union([
    z.strictObject({ section: z.string().nullable(), total: z.int().nonnegative(), lignes: z.array(row).max(8), autres: z.int().nonnegative(),
      controlePrioritaire: z.strictObject({ poste: z.string(), outil: z.literal("lister_preuves_poste") }).optional(),
      portee: z.enum(["vue", "lot", "affaire"]), tri: z.enum(["liste", "ecart_pct"]),
      restants: z.int().nonnegative(), suivant: z.string().nullable(), avertissement: z.string().optional(),
    }),
    error,
  ]),
  lister_preuves_poste: z.union([
    z.strictObject({
      ...identity, lot: z.string().nullable(), mesure: quantity, unite: z.string().nullable(), partiel: z.boolean(),
      total: z.int().nonnegative(), suivant: z.int().nonnegative().nullable(),
      preuves: z.array(z.strictObject({
        preuve: z.string().nullable(), plan: z.string().nullable(), indice: z.string().nullable(), page: z.int().positive().nullable(),
        role: z.enum(["contribution", "indice", "alternative"]), quantite: z.number(), unite: z.string(),
        exclue: z.boolean(), traceVectoriel: z.boolean(), coteAVerifier: z.literal(true).optional(),
      })),
    }),
    error,
  ]),
  ouvrir_preuve_ecart: z.union([
    z.strictObject({ ...detail, plan: sheet, controleCote, cadrage: cadrage.optional() }),
    z.strictObject({ ...detail, plan: z.null(), planIndisponible: z.string().min(1) }),
    error,
  ]),
};
