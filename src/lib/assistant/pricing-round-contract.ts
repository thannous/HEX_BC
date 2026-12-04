import { z } from "zod";

import {
  PRICING_ROUND_K_FO_MAX, PRICING_ROUND_REASONS, PRICING_ROUND_STATUSES, pricingRoundReasonLabel, pricingRoundStatusLabel,
  type PricingRoundReason, type PricingRoundStatus,
} from "@/lib/estimates/pricing-round";

/**
 * The pricing round of a draft (TI-746, delivery 2), declared once for WebMCP, the written assistant and the voice. The
 * page acts: it walks the lines to price, reads a line's offers, and shows on a card the simulation of one change on one
 * line. Nothing here writes: « Appliquer » is the member's gesture on the card, never a tool.
 */

const STATUSES = {
  inclus: "included", pour_memoire: "for_memory", hors_lot: "out_of_scope", sans_objet: "not_applicable",
} as const satisfies Record<string, PricingRoundStatus>;
const REASONS = {
  autre_lot: "other_trade", fourni_client: "client_supplied", compris_ailleurs: "included_elsewhere",
  sans_objet_apres_verification: "not_required_after_check", pour_memoire_dpgf: "dpgf_memory_item",
} as const satisfies Record<string, PricingRoundReason>;
const CHANGES = ["retenir_offre", "k_fo", "statut"] as const;
const keys = <T extends Record<string, unknown>>(record: T) => Object.keys(record) as [keyof T & string, ...Array<keyof T & string>];

/** The words of a status or a reason the member must have said for a proposal to carry it. */
const STATUS_WORDS: Record<PricingRoundStatus, RegExp> = {
  included: /\b(inclus|incluse|compris|comprise)\b/,
  for_memory: /\b(pour memoire|pm)\b/,
  out_of_scope: /\bhors (du )?(lot|perimetre|marche)\b/,
  not_applicable: /\b(sans objet|non applicable)\b/,
};
const REASON_WORDS: Record<PricingRoundReason, RegExp> = {
  other_trade: /\b(autre (lot|corps d etat|corps de metier|entreprise)|corps d etat)\b/,
  client_supplied: /\b(fourni|fournie|fournis|realise|realisee) par (le|la) (client|maitre d ouvrage|moa)\b|\bfourniture client\b/,
  included_elsewhere: /\b(compris|comprise|inclus|incluse|prevu|prevue|chiffre|chiffree) (dans une autre ligne|ailleurs)\b|\bdeja (compris|inclus|chiffre)\b/,
  not_required_after_check: /\b(sans objet apres verification|(pas|plus) (necessaire|utile|requis))\b/,
  dpgf_memory_item: /\bdpgf\b/,
};

export const pricingRoundNextTool = {
  name: "ligne_suivante_a_chiffrer",
  description: "Lance à l’écran la tournée de chiffrage du devis ouvert, ou passe à la ligne suivante : la page propose d’abord la présélection fournisseurs, puis sélectionne une à une les lignes « Prix manquant » et « Non chiffrée », dans l’ordre de la grille. Ne change rien au devis.",
  input: z.strictObject({}),
};

export const pricingRoundOffersTool = {
  name: "lire_offres_ligne",
  description: "Lit les offres fournisseurs de la ligne sélectionnée, comme le comparateur : pour chacune l’identifiant offre, le fournisseur, la référence, le prix unitaire dans l’unité de la ligne, la date, si elle est périmée et si elle est applicable. Ne change rien.",
  input: z.strictObject({}),
};

export const pricingRoundPrepareTool = {
  name: "preparer_proposition_ligne",
  description: "Prépare à l’écran, sur la ligne sélectionnée quand l’utilisateur a posé sa question, une seule proposition : retenir une offre lue par lire_offres_ligne, changer le K FO, ou passer la ligne dans un statut avec son motif. La page montre l’avant et l’après calculés par le moteur du devis. N’enregistre rien : l’utilisateur clique lui-même sur « Appliquer ». Aucun prix libre : un prix vient d’une offre lue ou d’une saisie au clavier.",
  input: z.strictObject({
    changement: z.enum(CHANGES),
    offre: z.uuid().optional().describe("Pour « retenir_offre » : l’identifiant offre lu par lire_offres_ligne."),
    kFo: z.number().positive().max(PRICING_ROUND_K_FO_MAX).optional().describe("Pour « k_fo » : le coefficient dit, par exemple 1,15."),
    statut: z.enum(keys(STATUSES)).optional()
      .describe(`Pour « statut » : ${Object.entries(STATUSES).map(([key, status]) => `${key} (${pricingRoundStatusLabel(status)})`).join(", ")}.`),
    motif: z.enum(keys(REASONS)).optional()
      .describe(`Pour « statut » : ${Object.entries(REASONS).map(([key, reason]) => `${key} (${pricingRoundReasonLabel(reason)})`).join(", ")}.`),
  }),
};
export type PricingRoundPrepareInput = z.infer<typeof pricingRoundPrepareTool.input>;

/** The same tool in the browser (WebMCP): no question to compare, it acts on the line shown when it is called. */
export const PRICING_ROUND_PREPARE_WEBMCP_DESCRIPTION = "Prépare à l’écran, sur la ligne courante de la tournée de chiffrage, une seule proposition : retenir une offre lue par comparer_offres_fournisseurs, changer le K FO, ou passer la ligne dans un statut avec son motif. La page montre l’avant et l’après calculés par le moteur du devis. N’enregistre rien : l’utilisateur clique lui-même sur « Appliquer ». Aucun prix libre.";

export const pricingRoundChangeSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("offer"), offerId: z.uuid() }),
  z.strictObject({ type: z.literal("k_fo"), kFo: z.number().positive().max(PRICING_ROUND_K_FO_MAX) }),
  z.strictObject({ type: z.literal("status"), status: z.enum(PRICING_ROUND_STATUSES), reason: z.enum(PRICING_ROUND_REASONS).nullable() }),
]);
export type PricingRoundChange = z.infer<typeof pricingRoundChangeSchema>;
export const pricingRoundActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("next") }),
  /** The line selected when the member asked: the page prepares nothing on another one. */
  z.strictObject({ type: z.literal("prepare"), lineId: z.uuid(), change: pricingRoundChangeSchema }),
]);
export type PricingRoundAction = z.infer<typeof pricingRoundActionSchema>;
export const pricingRoundWorkflowSchema = z.strictObject({
  kind: z.literal("pricing_round"),
  versionId: z.uuid(),
  action: pricingRoundActionSchema,
});
export type PricingRoundWorkflow = z.infer<typeof pricingRoundWorkflowSchema>;

/** What the round's tools answer when the member asks to apply: a gesture on the card, never a tool. */
export const PRICING_ROUND_APPLY_REFUSAL = "Je n’applique rien moi-même : cliquez sur « Appliquer » sur la carte de la proposition.";
/** What a dictated price gets: a price comes from an offer read, or from the keyboard (owner's decision 2). */
export const PRICING_ROUND_FREE_PRICE_REFUSAL = "Un prix dicté n’est pas retenu : un prix vient d’une offre lue ou d’une saisie au clavier dans la ligne. Rien n’a été préparé.";

const normalized = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("fr")
  .replace(/[’'`]/g, " ").replace(/\s+/g, " ");
const negated = (said: string, index: number) =>
  /\b(pas|non|aucun|aucune|jamais|ni|sans)\b/.test(said.slice(0, index).split(" ").slice(-4).join(" "));
/** Words said at least once without a negation just before (« pas inclus » says none). */
function says(said: string, words: RegExp) {
  return [...said.matchAll(new RegExp(words.source, "g"))].some(({ index }) => !negated(said, index));
}

/**
 * The numbers a sentence says, in digits, decimal ones included: « 1,15 », « 1.15 », « 84 », « 1 200,50 ». A part of a
 * reference (« 5.2.1 ») or a negative number says none.
 */
export function saidDecimals(text: string) {
  const number = /(?<![\d.,\-−])(\d{1,3}(?:[   ]\d{3})+|\d+)(?:[.,](\d+))?(?![\d]|[.,]\d|[   ]\d{3}\b)/g;
  return [...text.matchAll(number)].map(([, whole, decimals]) => Number(`${whole.replace(/\D/g, "")}.${decimals ?? "0"}`));
}

/** The amounts a sentence says in euros (« 90 € », « 90 euros », « 84,50 EUR »), in cents. */
export function saidEuroCents(text: string) {
  const amount = /(?<![\d.,\-−])(\d{1,3}(?:[   ]\d{3})+|\d+)(?:[.,](\d{1,2}))?\s*(?:€|euros?\b|eur\b)/gi;
  return [...text.matchAll(amount)].map(([, whole, decimals]) => Number(whole.replace(/\D/g, "")) * 100 + Number((decimals ?? "0").padEnd(2, "0")));
}

/** An offer of the line as the comparator reads it: what the member may have named it by. */
export type SaidOffer = {
  id: string; supplierName: string; reference: string | null; linePriceCents: number; applicable: boolean; cheapest: boolean;
};

/**
 * The change a request prepares, from the tool's input, or why nothing is prepared. Each value is taken only when the
 * member said it in `question` (as typed or transcribed): an offer by its supplier, its reference, its price or « la
 * moins chère »; a K FO by its figure; a status and its reason by their words. A price said in euros never becomes a
 * price: it only names an offer read at that price. WebMCP passes no question: the agent acts for the member in the
 * browser, and the card still waits for the member's « Appliquer ».
 */
export function pricingRoundChange(
  input: PricingRoundPrepareInput, offers: readonly SaidOffer[] | null, question?: string,
): { change: PricingRoundChange } | { refusal: string } {
  const said = question === undefined ? null : normalized(question);
  const euros = question === undefined ? [] : saidEuroCents(question);
  if (input.changement === "retenir_offre") {
    const offer = offers?.find(({ id }) => id === input.offre);
    if (!input.offre || !offer) return { refusal: "Cette offre n’est pas une offre lue de la ligne : appelle lire_offres_ligne, puis retiens l’une des offres lues. Rien n’a été préparé." };
    if (!offer.applicable) return { refusal: "Cette offre n’est pas applicable à la ligne (unité, devise, minimum ou validité) : rien n’a été préparé." };
    if (euros.some((cents) => cents !== offer.linePriceCents)) return { refusal: PRICING_ROUND_FREE_PRICE_REFUSAL };
    if (said !== null && !saysOffer(said, euros, offer)) {
      return { refusal: "L’offre retenue doit être nommée dans la demande (fournisseur, référence, prix lu ou « la moins chère ») : rien n’a été préparé." };
    }
    return { change: { type: "offer", offerId: offer.id } };
  }
  if (euros.length) return { refusal: PRICING_ROUND_FREE_PRICE_REFUSAL };
  if (input.changement === "k_fo") {
    if (input.kFo === undefined) return { refusal: "Le K FO demandé manque : rien n’a été préparé." };
    if (question !== undefined && !saidDecimals(question).includes(input.kFo)) {
      return { refusal: "Le K FO doit être dit dans la demande, en chiffres : rien n’a été préparé." };
    }
    return { change: { type: "k_fo", kFo: input.kFo } };
  }
  const status = input.statut ? STATUSES[input.statut] : undefined;
  if (!status) return { refusal: "Le statut demandé manque : rien n’a été préparé." };
  if (said !== null && !says(said, STATUS_WORDS[status])) {
    return { refusal: `Le statut « ${pricingRoundStatusLabel(status)} » doit être dit dans la demande : rien n’a été préparé.` };
  }
  const reason = input.motif ? REASONS[input.motif] : null;
  // A reason not said is left out: the page then asks for one if the line needs it, and prepares nothing.
  return { change: { type: "status", status, reason: reason && (said === null || says(said, REASON_WORDS[reason])) ? reason : null } };
}

function saysOffer(said: string, euros: readonly number[], offer: SaidOffer) {
  const name = normalized(offer.supplierName).trim();
  const reference = offer.reference ? normalized(offer.reference).trim() : "";
  return (name.length >= 2 && said.includes(name)) || (reference.length >= 3 && said.includes(reference))
    || euros.includes(offer.linePriceCents) || (offer.cheapest && says(said, /\b(la |l )?moins chere?\b|\bmeilleur prix\b/));
}
