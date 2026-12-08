import { fillPlaceholders } from "@/lib/takeoff/item-template-messages";

/**
 * The sentences that say why a takeoff request did not start, waits or stopped, and what to do; the bounds of a reading
 * against the list of items; why a relaunch cannot read the plans of the analysis it replaces as they were. Each French
 * text is a key of the interface catalogs, written here as a `label` the catalogue scan reads
 * (scripts/i18n/catalogue-inputs.cjs).
 *
 * The servers write them in French (launch-request.ts, poste-reading-bounds-text.ts) and they travel as that sentence:
 * in the affaire's takeoff state, the activity center's contract, the server actions' errors and the API's bodies, whose
 * readers outside the interface keep the French. The interface translates such a sentence where it shows it
 * (`translateTakeoffReason`): it finds the text the sentence was written from, takes the member's language of it and
 * fills in its values. Names and numbers stay as written; a value that is itself one of these texts (a count, the
 * bounds, the plans without a copy) is translated in turn.
 */
export const TAKEOFF_REASON_COPY = {
  dossierEmpty: { label: "Ajoutez le dossier de consultation pour pouvoir choisir les plans à analyser." },
  dossierProcessing: { label: "Le classement des documents est en cours. Vous pourrez choisir les plans en confirmant le brief." },
  dossierToReview: { label: "Vérifiez les pièces du dossier avant de confirmer le brief et de choisir les plans." },
  briefNotConfirmed: { label: "Confirmez le brief de l’affaire. Vous pourrez choisir les plans à analyser." },
  noExploitablePlan: { label: "Dossier confirmé sans plan exploitable : ajoutez un plan PDF pour que le métré démarre." },
  planCopyMissing: { label: "Copie de travail manquante ou illisible pour {names}. Rendez la pièce accessible ou retirez-la du dossier." },
  planCopyMissingUnnamed: {
    label: "Copie de travail manquante ou illisible pour un plan du dossier. Rendez la pièce accessible ou retirez-la du dossier.",
  },
  preparationNeedsReview: { label: "Choisissez dans les options du métré la version à retenir des plans concernés." },
  planSetTooLarge: { label: "Les plans {names} dépassent les limites d’une analyse. Restreignez-les dans les options du métré." },
  planSetTooLargeUnnamed: { label: "Les plans dépassent les limites d’une analyse. Restreignez-les dans les options du métré." },
  readingTooLarge: { label: "Les plans {names} dépassent les limites d’une lecture contre la liste des postes. {bounds}" },
  readingTooLargeUnnamed: { label: "Les plans dépassent les limites d’une lecture contre la liste des postes. {bounds}" },
  takeoffDisabled: { label: "Le métré n’est pas activé pour cette entreprise." },
  operatorRequired: { label: "Prise en charge par un métreur requise." },
  mandateRequired: { label: "La confirmation du dossier n’a engagé aucun forfait ChatGPT. Un métreur peut le prendre en charge." },
  localRuntimeRequired: { label: "Ouvrez MergeOne sur le Mac connecté, puis reprenez la demande." },
  hostNotAuthorised: { label: "Cette adresse ne peut pas utiliser le forfait ChatGPT. Ouvrez MergeOne sur le Mac connecté." },
  chatgptNotConnected: { label: "Forfait ChatGPT non connecté. Connectez-le dans Mon profil, puis reprenez avec votre forfait." },
  apiKeyConnectionChanged: { label: "La clé API OpenAI du payeur a été remplacée ou retirée. Reprenez avec votre propre connexion." },
  chatgptAccessRevoked: { label: "Connexion ChatGPT expirée ou partage révoqué. Reconnectez votre forfait dans Mon profil, puis reprenez." },
  chatgptModelMissing: { label: "Aucun modèle ChatGPT choisi. Choisissez-en un dans Mon profil, puis reprenez." },
  chatgptSelectionChanged: {
    label: "Le compte, le modèle ou l’effort ChatGPT a changé depuis la confirmation. Reprenez avec votre forfait pour confirmer ces réglages.",
  },
  payerNotEligible: {
    label: "La personne qui devait payer ne peut plus lancer de métré sur cette affaire. Un métreur peut le prendre en charge.",
  },
  admissionLimit: { label: "Trop d’analyses en cours ou récentes sur ce forfait. Le métré démarrera dès que possible." },
  sourceUnreadable: { label: "Une pièce du dossier n’a pas pu être lue. Nouvelle tentative automatique." },
  anotherAnalysisRunning: { label: "Une autre analyse de l’affaire est en cours." },
  itemListToPrepare: {
    label: "Validez la liste des postes depuis les plans, choisissez le gabarit de repli ou préparez le DPGF dans les détails du métré.",
  },
  evaluationFailed: { label: "La vérification du dossier a échoué plusieurs fois. Reprenez la demande pour réessayer." },
  superseded: {
    label: "Métré automatique remplacé par une relance de l’analyse : une nouvelle analyse se lance depuis les options du métré.",
  },
  budgetExhausted: { label: "Le budget de cette analyse est épuisé. Une nouvelle analyse se lance depuis les options du métré." },
  stoppedByMember: {
    label: "Métré arrêté à la demande d’un métreur : les plans déjà lus restent disponibles, les autres n’ont pas été lus.",
  },
  // The same reasons for a member whose gesture reads « avec ma clé API »: their instruction names no plan to resume with.
  chatgptNotConnectedWithKey: { label: "Forfait ChatGPT non connecté. Reprenez la demande avec la source IA choisie." },
  chatgptSelectionChangedWithKey: {
    label: "Le compte, le modèle ou l’effort ChatGPT a changé depuis la confirmation. Reprenez la demande pour confirmer les réglages affichés.",
  },
  keyLimitReached: {
    label: "Une limite de cette demande payée avec la clé API OpenAI est atteinte. Le motif est indiqué sur chaque plan.",
  },
  // The bounds of a reading against the list of items, then the counts they are said with.
  readingBounds: { label: "Lecture de {items} sur {plans} : {calls}, environ {duration} sur un Mac." },
  // One literal: the catalogue scan reads a `label` written as a single string.
  readingBoundsExceeded: {
    label: "Lecture de {items} sur {plans} : {calls}, environ {duration} sur un Mac. Au plus {requestCalls} appels de lecture par demande, {planCalls} par plan et {planPages} pages par plan : réduisez les plans ou les pages à lire.",
  },
  readingBudgetLeft: {
    label: "{bounds} Le budget qui reste à cette analyse ne permet plus ses appels : relancez-la depuis les options du métré.",
  },
  itemsOne: { label: "{count} poste" },
  itemsMany: { label: "{count} postes" },
  plansOne: { label: "{count} plan" },
  plansMany: { label: "{count} plans" },
  readingCallsOne: { label: "{count} appel de lecture" },
  readingCallsMany: { label: "{count} appels de lecture" },
  readingCallsWithClassifier: { label: "{reading} et {count} de classification vectorielle au plus" },
  // The plans of an analysis that have no working copy now, then why it is not relaunched as it was.
  removedOne: { label: "{names} n’est plus dans les plans de l’affaire" },
  removedMany: { label: "{names} ne sont plus dans les plans de l’affaire" },
  missingOne: { label: "{names} n’a pas de copie de travail pour l’instant (manquante ou illisible)" },
  missingMany: { label: "{names} n’ont pas de copie de travail pour l’instant (manquante ou illisible)" },
  removedAndMissing: { label: "{removed} ; {missing}" },
  relaunchChoice: { label: "{withoutCopy} : l’analyse ne peut pas être relancée telle quelle. Les autres plans peuvent être relus." },
  relaunchNever: { label: "{withoutCopy} : cette analyse ne peut plus être relancée." },
  relaunchWaitsOne: { label: "{withoutCopy} : l’analyse se relance quand ce plan a de nouveau sa copie." },
  relaunchWaitsMany: { label: "{withoutCopy} : l’analyse se relance quand ces plans ont de nouveau leur copie." },
  relaunchRefreshPlans: { label: "{withoutCopy}. Actualisez les plans à relancer." },
} as const;
export type TakeoffReasonCopyKey = keyof typeof TAKEOFF_REASON_COPY;

/** One of these texts in French, its `{placeholders}` filled with the values given. */
export function sayTakeoffReason(key: TakeoffReasonCopyKey, values: Readonly<Record<string, string | number>> = {}) {
  return fillPlaceholders(TAKEOFF_REASON_COPY[key].label, values);
}

const ITEMS = ["itemsOne", "itemsMany"] as const;
const PLANS = ["plansOne", "plansMany"] as const;
const READING_CALLS = ["readingCallsOne", "readingCallsMany"] as const;
const BOUNDS = ["readingBounds", "readingBoundsExceeded"] as const;
const REMOVED = ["removedOne", "removedMany"] as const;
const MISSING = ["missingOne", "missingMany"] as const;

/**
 * The values that are themselves texts of this table, and which: such a value must be one of them, so that a sentence is
 * recognised only as it was written. Any other value (a name, a number, a duration) is free.
 */
const NESTED: Readonly<Record<string, readonly TakeoffReasonCopyKey[]>> = {
  bounds: BOUNDS,
  items: ITEMS,
  plans: PLANS,
  reading: READING_CALLS,
  calls: [...READING_CALLS, "readingCallsWithClassifier"],
  removed: REMOVED,
  missing: MISSING,
  withoutCopy: [...REMOVED, ...MISSING, "removedAndMissing"],
};
/** Counts and the parts of a list are said only inside a sentence: a whole message is never one of them. */
const FRAGMENTS = new Set<TakeoffReasonCopyKey>([...ITEMS, ...PLANS, ...READING_CALLS, "readingCallsWithClassifier", ...REMOVED,
  ...MISSING, "removedAndMissing"]);
const SENTENCES = (Object.keys(TAKEOFF_REASON_COPY) as TakeoffReasonCopyKey[]).filter((key) => !FRAGMENTS.has(key));

type Template = { pattern: RegExp; slots: string[] };
const templates = new Map<TakeoffReasonCopyKey, Template>();
function template(key: TakeoffReasonCopyKey): Template {
  const known = templates.get(key);
  if (known) return known;
  const slots: string[] = [];
  const source = TAKEOFF_REASON_COPY[key].label.split(/(\{\w+\})/u).map((part) => {
    const slot = /^\{(\w+)\}$/u.exec(part)?.[1];
    if (!slot) return part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    slots.push(slot);
    return "(.+?)";
  }).join("");
  const compiled = { pattern: new RegExp(`^${source}$`, "u"), slots };
  templates.set(key, compiled);
  return compiled;
}

function recognise(message: string, keys: readonly TakeoffReasonCopyKey[], translate: (key: string) => string): string | null {
  for (const key of keys) {
    const { pattern, slots } = template(key);
    const match = pattern.exec(message);
    if (!match) continue;
    const values: Record<string, string> = {};
    const filled = slots.every((slot, index) => {
      const value = match[index + 1];
      const nested = NESTED[slot];
      const said = nested ? recognise(value, nested, translate) : value;
      if (said === null) return false;
      values[slot] = said;
      return true;
    });
    if (filled) return fillPlaceholders(translate(TAKEOFF_REASON_COPY[key].label), values);
  }
  return null;
}

/**
 * A takeoff reason written in French by `describeTakeoffLaunchReason` and its kin, in the language `translate` gives
 * (the interface's dictionary lookup); any other text is returned as written.
 */
export function translateTakeoffReason(message: string, translate: (key: string) => string): string {
  return recognise(message, SENTENCES, translate) ?? message;
}
