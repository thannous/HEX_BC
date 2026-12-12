import { z } from "zod";

import type { compareOffersForLine } from "@/components/estimates/supplier-comparison-amounts";
import {
  PRICING_ROUND_K_FO_MAX, PRICING_ROUND_REASONS, PRICING_ROUND_STATUSES, pricingRoundReasonLabel, pricingRoundStatusLabel,
  type PricingRoundReason, type PricingRoundStatus,
} from "@/lib/estimates/pricing-round";

import { deniedBefore, prepareSentence, saidNumbers } from "./said-numbers";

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
  description: "Lit les offres fournisseurs de la ligne sélectionnée, comme le comparateur : pour chacune l’identifiant offre, le fournisseur, la référence, le prix unitaire dans l’unité de la ligne ; une offre périmée, ou qui ne peut pas être retenue, le dit avec sa raison. Ne change rien.",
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
export const PRICING_ROUND_PREPARE_WEBMCP_DESCRIPTION = "Prépare à l’écran, sur la ligne courante de la tournée de chiffrage, une seule proposition : retenir une offre lue par comparer_offres_fournisseurs, changer le K FO, ou passer la ligne dans un statut avec son motif. La réponse distingue le coût, la vente et le total HT simulés par le moteur. Utilise uniquement apres.total_devis_ht pour le devis après simulation, sans faire de calcul. N’enregistre rien, le chiffreur clique lui-même sur « Appliquer ».";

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
/**
 * What the round refuses outside engine 3 (review 1): engines 1 and 2 have no pricing status (every line counts as
 * « Chiffrée »), and the round keeps the K FO to engine 3, whose simulation carries its manual mark.
 */
export const PRICING_ROUND_ENGINE_REFUSALS = {
  kFo: "La tournée ne change le K FO qu’au moteur 3 ; changez-le dans la grille. Rien n’a été préparé.",
  status: "Aux moteurs 1 et 2, toute ligne compte comme « Chiffrée » : la tournée n’en change pas le statut. Rien n’a été préparé.",
} as const;
/** What the line's tools answer once the round moved in the same answer: the line asked about is not the one shown. */
export const PRICING_ROUND_LINE_CHANGED = "La tournée est passée à une autre ligne dans cette réponse : la ligne a changé, redemandez sur la nouvelle ligne. Rien n’a été lu ni préparé.";
/** What a dictated price gets: a price comes from an offer read, or from the keyboard (owner's decision 2). */
export const PRICING_ROUND_FREE_PRICE_REFUSAL = "Un prix dicté n’est pas retenu : un prix vient d’une offre lue ou d’une saisie au clavier dans la ligne. Rien n’a été préparé.";

/**
 * A question as the checks read it: `text` is said-numbers' prepared sentence, `folded` the same characters one for one
 * (accents dropped, lower case, apostrophes as spaces), so that a word found in `folded` is denied or not in `text`.
 */
type Question = { text: string; folded: string };
const fold = (value: string) => Array.from(value, (character) => {
  const plain = character.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("fr");
  return plain.length === character.length ? plain : character;
}).join("").replace(/[’'`]/g, " ");
function readQuestion(question: string): Question {
  const text = prepareSentence(question);
  return { text, folded: fold(text) };
}
/** Where words are said without a negation before them in their clause (« n’est plus incluse » says none). */
function saidAt(question: Question, words: RegExp) {
  const pattern = new RegExp(words.source.replaceAll(" ", "\\s+"), "gu");
  return [...question.folded.matchAll(pattern)].map(({ index }) => index).filter((index) => !deniedBefore(question.text, index));
}
const says = (question: Question, words: RegExp) => saidAt(question, words).length > 0;
/** A supplier's name or a reference as whole words: « Lot » is not said by « lotus », « OFF » not by « offre ». */
const wholeWords = (value: string) => new RegExp(`(?<![\\p{L}\\p{N}])${fold(value).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`);

/** The amounts a sentence says in euros (« 90 € », « 90 euros », « 84,50 EUR »), in cents, with where they stand. */
function saidEuros(text: string) {
  const amount = /(?<![\d.,\-−])(\d{1,3}(?:[   ]\d{3})+|\d+)(?:[.,](\d{1,2}))?\s*(?:€|euros?\b|eur\b)/gi;
  return [...text.matchAll(amount)].map(({ 1: whole, 2: decimals, index }) => ({
    index, cents: Number(whole.replace(/\D/g, "")) * 100 + Number((decimals ?? "0").padEnd(2, "0")),
  }));
}

/** The amounts a sentence says in euros, in cents. */
export function saidEuroCents(text: string) {
  return saidEuros(text).map(({ cents }) => cents);
}

/** « K FO », « KFO », « coef », « coefficient »: what a K FO is said after. */
const K_FO_WORD = /(?<![\p{L}\p{N}])(?:k\s*\.?\s*fo|coef(?:ficient)?)(?!\p{L})/gu;
/** Between « K FO » and its figure, a few words of the same sentence: « K FO à 1,2 », « K FO : 1,2 », « K FO de la ligne 2 à 1,2 ». */
const K_FO_GAP = /^[^,;!?\n]{0,40}$/u;

/**
 * Whether the question says this K FO: a plain number (no rank, date, bound, alternative, reference, sign or negation,
 * as said-numbers.ts reads them), the first one said after « K FO » or « coefficient » in the same sentence.
 */
function saysKFo(question: Question, kFo: number) {
  const numbers = saidNumbers(question.text);
  return [...question.folded.matchAll(K_FO_WORD)].some(({ index, 0: word }) => {
    const after = index + word.length;
    const figure = numbers.find((number) => number.start >= after && number.kind === "plain" && !deniedBefore(question.text, number.start)
      && K_FO_GAP.test(question.text.slice(after, number.start)) && !/\.\s/u.test(question.text.slice(after, number.start)));
    return figure !== undefined && figure.value !== null && Math.abs(figure.value - kFo) < 1e-9;
  });
}

/** An offer of the line as the comparator reads it: what the member may have named it by. */
export type SaidOffer = {
  id: string; supplierName: string; reference: string | null; linePriceCents: number; applicable: boolean; cheapest: boolean;
};

/** The offers a request may name, from the comparator's rows of the line: one list for every channel. */
export function saidOffers({ offers, cheapest }: ReturnType<typeof compareOffersForLine>): SaidOffer[] {
  return offers.map((row) => ({
    id: row.offer.supplier_price_id, supplierName: row.offer.supplier_name, reference: row.offer.supplier_reference ?? null,
    linePriceCents: row.linePrice.priceCents, applicable: !row.ineligibility, cheapest: row === cheapest,
  }));
}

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
  const said = question === undefined ? null : readQuestion(question);
  // A price denied (« pas l’offre à 120 euros ») is no price said.
  const euros = said === null ? [] : saidEuros(said.text).filter(({ index }) => !deniedBefore(said.text, index));
  if (input.changement === "retenir_offre") {
    const offer = offers?.find(({ id }) => id === input.offre);
    if (!input.offre || !offer || !offers) return { refusal: "Cette offre n’est pas une offre lue de la ligne : appelle lire_offres_ligne, puis retiens l’une des offres lues. Rien n’a été préparé." };
    if (!offer.applicable) return { refusal: "Cette offre n’est pas applicable à la ligne (unité, devise, minimum ou validité) : rien n’a été préparé." };
    if (euros.some(({ cents }) => cents !== offer.linePriceCents)) return { refusal: PRICING_ROUND_FREE_PRICE_REFUSAL };
    if (said !== null) {
      const named = namedOffers(said, euros.map(({ cents }) => cents), offers);
      if (!named.includes(offer)) {
        return { refusal: "L’offre retenue doit être nommée dans la demande (fournisseur, référence, prix lu ou « la moins chère ») : rien n’a été préparé." };
      }
      // An offer that may not be retained (expired, another unit) leaves the choice to the one that may.
      if (named.filter(({ applicable }) => applicable).length > 1) {
        return { refusal: "Plusieurs offres de la ligne répondent à la demande : demande au chiffreur le prix ou la référence de celle à retenir. Rien n’a été préparé." };
      }
    }
    return { change: { type: "offer", offerId: offer.id } };
  }
  if (euros.length) return { refusal: PRICING_ROUND_FREE_PRICE_REFUSAL };
  if (input.changement === "k_fo") {
    if (input.kFo === undefined) return { refusal: "Le K FO demandé manque : rien n’a été préparé." };
    if (said !== null && !saysKFo(said, input.kFo)) {
      return { refusal: "Le K FO doit être dit dans la demande, en chiffres, juste après « K FO » ou « coefficient » : rien n’a été préparé." };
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

/**
 * The offers of the line the question names: each thing it says (a supplier, a reference, a price read, « la moins
 * chère ») names some offers, and the question names those that every one of them names. A word denied names none.
 */
function namedOffers(said: Question, euros: readonly number[], offers: readonly SaidOffer[]) {
  const groups: SaidOffer[][] = [];
  const byWords = (value: (offer: SaidOffer) => string | null, shortest: number) => {
    const values = new Map<string, SaidOffer[]>();
    for (const offer of offers) {
      const key = fold(value(offer) ?? "").trim();
      if (key.length >= shortest) values.set(key, [...values.get(key) ?? [], offer]);
    }
    for (const [key, named] of values) if (says(said, wholeWords(key))) groups.push(named);
  };
  byWords((offer) => offer.supplierName, 2);
  byWords((offer) => offer.reference, 3);
  for (const cents of new Set(euros)) groups.push(offers.filter((offer) => offer.linePriceCents === cents));
  if (says(said, /\b(la |l )?moins chere?\b|\bmeilleur prix\b/)) groups.push(offers.filter((offer) => offer.cheapest));
  if (!groups.length) return [];
  return groups.reduce((kept, named) => kept.filter((offer) => named.includes(offer)));
}
