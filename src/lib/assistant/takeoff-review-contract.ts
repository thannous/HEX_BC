import { z } from "zod";

import { itemDpgfProposalSchema } from "@/lib/takeoff/item-dpgf-proposal";
import { ITEM_SET_ASIDE_REASONS, type ItemSetAsideReason } from "@/lib/takeoff/item-table";
import { ITEM_SET_ASIDE_REASON_LABELS } from "@/lib/takeoff/item-table-labels";

import { deniedBefore, prepareSentence, saidNumbers, saysNegation } from "./said-numbers";

/**
 * The guided review of the takeoff's gaps (TI-745), declared once for WebMCP, the written assistant and the voice. The
 * page acts: it filters the gaps to verify, opens an item's detail, moves to the next one or opens one of the detail's own
 * confirmations, filled. On a painted sheet it can also frame the view or preview a temporary marker. Nothing here writes.
 */

const GESTURES = { accepter_mesure: "accept_measured", ecarter: "set_aside", saisir_quantite: "enter_quantity" } as const;
export type TakeoffReviewGesture = (typeof GESTURES)[keyof typeof GESTURES];
export const TAKEOFF_REVIEW_GESTURE_LABELS: Record<TakeoffReviewGesture, string> = {
  accept_measured: "Accepter le mesuré", set_aside: "Écarter", enter_quantity: "Saisir une quantité",
};

const REASONS = {
  hors_perimetre: "out_of_scope", doublon: "duplicate", erreur_lecture: "reading_error", autre: "other",
} as const satisfies Record<string, ItemSetAsideReason>;
/** The words of a reason the member must have said for it to be chosen in the dialog. */
const REASON_WORDS: Record<ItemSetAsideReason, RegExp> = {
  out_of_scope: /\bhors (du )?(perimetre|lot)\b/,
  duplicate: /\bdoublons?\b/,
  reading_error: /\berreurs? de lecture\b/,
  other: /\b(autre motif|motif autre)\b/,
};
/** Upper bound of a quantity the dialog starts with (the detail's field takes it as typed). */
export const TAKEOFF_REVIEW_QUANTITY_MAX = 999_999_999;

/** Section names are the dossier's: bounded as the table bounds them. */
const sectionInput = z.string().trim().min(1).max(200);

export const takeoffReviewStartTool = {
  name: "revoir_ecarts_metre",
  description: "Lance à l’écran la revue guidée des écarts du métré de l’affaire ouverte : la page filtre les postes dont la quantité à retenir (ce qu’une acceptation retiendrait) s’écarte de plus de 1 % de la quantité DPGF et ouvre la fiche du premier. Ne décide rien.",
  input: z.strictObject({
    section: sectionInput.optional().describe("Nom du lot ou de la section, seulement si l’utilisateur en nomme un."),
  }),
};

export const takeoffReviewNextTool = {
  name: "poste_suivant",
  description: "Passe au poste suivant de la revue des écarts du métré, comme le bouton « Suivant » de la fiche ouverte. Ne décide rien.",
  input: z.strictObject({}),
};

export const takeoffReviewPrepareTool = {
  name: "preparer_decision_poste",
  description: "Ouvre sur la fiche du poste affiché quand l’utilisateur a posé sa question la confirmation d’un geste (accepter le mesuré, écarter, saisir une quantité), préremplie avec le motif ou la quantité demandés. Si un autre poste est affiché entre-temps, rien ne s’ouvre. Pour reprendre la quantité DPGF d’un poste sans mesure, appelle proposer_quantite_dpgf. N’enregistre rien : le métreur vérifie et confirme lui-même à l’écran.",
  input: z.strictObject({
    geste: z.enum(Object.keys(GESTURES) as [keyof typeof GESTURES, ...Array<keyof typeof GESTURES>]),
    motif: z.enum(Object.keys(REASONS) as [keyof typeof REASONS, ...Array<keyof typeof REASONS>]).optional()
      .describe(`Pour « ecarter » : ${Object.entries(REASONS).map(([key, reason]) => `${key} (${ITEM_SET_ASIDE_REASON_LABELS[reason]})`).join(", ")}.`),
    quantite: z.number().int().positive().max(TAKEOFF_REVIEW_QUANTITY_MAX).optional()
      .describe("Pour « saisir_quantite » : la quantité entière demandée."),
  }),
};

/**
 * The same tool in the browser (WebMCP): no question to compare, it acts on the item shown when it is called. A quantity
 * it gives is shown to the member as the agent's, with nothing chosen for what it rests on.
 */
export const TAKEOFF_REVIEW_PREPARE_WEBMCP_DESCRIPTION = "Ouvre sur la fiche du poste affiché au moment de l’appel la confirmation d’un geste (accepter le mesuré, écarter, saisir une quantité), préremplie avec le motif ou la quantité donnés. Une quantité DPGF passe par proposer_quantite_dpgf, jamais par cet outil : une autre quantité est présentée au métreur comme proposée par l’agent, et il dit lui-même ce qui la fonde. Rien ne s’ouvre si une confirmation est déjà ouverte. N’enregistre rien : le métreur vérifie et confirme lui-même à l’écran.";

export const takeoffReviewReadTool = {
  name: "lire_ecarts_metre",
  description: "Lit les écarts du métré encore à vérifier dans l’affaire ouverte, tels que le tableau des postes les montre : nombre total, et pour les premiers postes leur lot, la référence et la quantité DPGF, la quantité mesurée sur plan (mesure), l’écart de la quantité à retenir à la DPGF (ecart, ecartPct) et l’état. Ne change pas l’écran.",
  input: z.strictObject({
    section: sectionInput.optional().describe("Nom du lot ou de la section, pour s’y limiter."),
  }),
};

export const takeoffDpgfProposalTool = {
  name: "proposer_quantite_dpgf",
  description: "Relit la quantité de référence DPGF du poste affiché sans mesure ni saisie. Présente la source DPGF et prépare la confirmation de la saisie quand la fiche le permet. N’enregistre aucune quantité.",
  input: z.strictObject({}),
};

/** The same tool in the browser (WebMCP): it reads the DPGF reference of the item shown when it is called. */
export const TAKEOFF_DPGF_PROPOSAL_WEBMCP_DESCRIPTION = "Relit la quantité de référence DPGF du poste affiché au moment de l’appel, s’il n’a ni mesure ni saisie et n’est pas écarté, et ouvre la confirmation « Saisir une quantité » avec la source DPGF quand la fiche propose la saisie. C’est le seul moyen de reprendre une quantité DPGF : ne la passe jamais à preparer_decision_poste. Rien ne s’ouvre si une confirmation est déjà ouverte. N’enregistre rien : le métreur vérifie et confirme lui-même à l’écran.";

const markerShapes = new Set(["entourer", "encadrer", "losange"]);

export const takeoffPlanCommandTool = {
  name: "commander_plan_metre",
  description: "Repère temporaire, centrage ou zoom. Sans cible, une forme corrige l’aperçu. Effacer retire cet aperçu. Gomme et quitter_gomme changent d’outil dans le détail. Seul un clic cible un tracé ou une forme. Aucun enregistrement ni comptage.",
  input: z.strictObject({
    geste: z.enum(["entourer", "encadrer", "losange", "effacer", "gomme", "quitter_gomme", "centrer", "ajuster", "agrandir", "reduire"]),
    texte: z.string().trim().min(1).max(120).optional().describe("Libellé à rechercher sur le plan, par exemple WC. Ne pas fournir de coordonnées avec un libellé."),
    occurrence: z.number().int().min(1).max(1000).optional().describe("Rang du libellé dans l’ordre de lecture, à partir de 1. Omettre sauf choix explicite."),
    x: z.number().min(0).max(100).optional().describe("Avec y, position horizontale en % de la feuille depuis le bord gauche."),
    y: z.number().min(0).max(100).optional().describe("Avec x, position verticale en % de la feuille depuis le haut."),
    taille: z.number().min(1).max(30).optional().describe("Taille du repère en % du petit côté de la feuille."),
  }).refine(({ geste, texte, occurrence, x, y, taille }) => {
    if ((x === undefined) !== (y === undefined) || (texte && x !== undefined) || (occurrence !== undefined && !texte)) return false;
    const target = Boolean(texte) || x !== undefined;
    if (markerShapes.has(geste)) return true;
    return taille === undefined && (geste === "centrer" ? target : !target);
  }, "Indiquez un libellé ou les deux coordonnées pour cibler la feuille. Réservez la taille aux repères."),
};

// The model chooses a gesture. The session, never the model, supplies the sheet handle.
export const planCommandRequestSchema = takeoffPlanCommandTool.input.safeExtend({ repere: z.uuid() });
const planCommandSchema = planCommandRequestSchema.safeExtend({ type: z.literal("plan") });
export type PlanCommand = z.infer<typeof planCommandSchema>;

// Arming this tool changes the next click. A mention, a question or a request to stop must never arm it.
export function planErasingRequested(question: string) {
  const text = prepareSentence(question).toLocaleLowerCase("fr").trim();
  if (saysNegation(text)) return false;
  const polite = /^(?:peux[- ]tu|pouvez[- ]vous)\s+/u;
  if (text.endsWith("?") && !polite.test(text)) return false;
  return /^(?:active[rz]?|sélectionne[rz]?|prends?|mets?|passe à|utilise[rz]?)\s+(?:l[’']outil\s+|la\s+)gomme(?: du métré)?(?:,? s[’']il (?:te|vous) plaît)?\s*[.!?]?$/u.test(text.replace(polite, ""));
}

// The spoken/written model has no picture of the sheet. Two explicit axes or percentages
// let the user point at a scan, without turning a room name or a dimension into a location.
export function planPointWasGiven(question: string, x: number, y: number) {
  const text = prepareSentence(question).toLocaleLowerCase("fr");
  // A coordinate from the right or bottom edge would need a conversion. Ask for the left and top offsets.
  if (/\b(?:ou|voire|soit|entre|droite|bas)\b/u.test(text)) return false;
  const axes = [...text.matchAll(/(?<![\p{L}\d])([xy])\s*(?:[:=à]\s*)?(\d{1,3}(?:[.,]\d+)?)(?!\d|[.,]\d|\p{L}|\s+(?:\d|(?:mm|cm|m|mètres?)\b))/gu)];
  const points = axes.length ? axes : [...text.matchAll(/(?<![\p{L}\d.,+-])(\d{1,3}(?:[.,]\d+)?)\s*(?:%|pour\s+cent\b)/gu)];
  if (points.length !== 2 || points.some(match => deniedBefore(text, match.index))) return false;
  const directions = [...text.matchAll(/\b(gauche|haut|horizontalement|verticalement)\b/gu)]
    .map(match => match[1] === "gauche" || match[1] === "horizontalement" ? "x" : "y");
  const order = axes.length ? axes.map(match => match[1]) : directions.length ? directions : ["x", "y"];
  if (order.length !== 2 || order[0] === order[1]) return false;
  if (directions.length && (directions.length !== 2 || directions.some((axis, i) => axis !== order[i]))) return false;
  return points.every((match, i) => Number(match[axes.length ? 2 : 1].replace(",", ".")) === (order[i] === "x" ? x : y));
}

const prefillSchema = z.strictObject({
  dpgf: itemDpgfProposalSchema.optional(),
  reason: z.enum(ITEM_SET_ASIDE_REASONS).optional(),
  quantity: z.number().int().positive().max(TAKEOFF_REVIEW_QUANTITY_MAX).optional(),
});
export const takeoffReviewActionSchema = z.discriminatedUnion("type", [
  planCommandSchema,
  z.strictObject({ type: z.literal("start"), section: sectionInput.nullable() }),
  z.strictObject({ type: z.literal("next") }),
  z.strictObject({ type: z.literal("prepare"), gesture: z.enum(Object.values(GESTURES) as [TakeoffReviewGesture, ...TakeoffReviewGesture[]]),
    prefill: prefillSchema,
    /** The item shown when the member asked: the page opens nothing on another one. */
    itemId: z.uuid() }),
]);
export type TakeoffReviewAction = z.infer<typeof takeoffReviewActionSchema>;
export const takeoffReviewWorkflowSchema = z.strictObject({
  kind: z.literal("takeoff"),
  projectId: z.uuid(),
  action: takeoffReviewActionSchema,
});
export type TakeoffReviewWorkflow = z.infer<typeof takeoffReviewWorkflowSchema>;

/** Lower case, without accents or apostrophes; line breaks kept, as they end a sentence. */
const normalized = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("fr")
  .replace(/[’'`]/g, " ").replace(/[^\S\n]+/g, " ");
const SENTENCE_END = /[.!?\n]/u;

// A guessed occurrence would silently choose one of several rooms instead of showing the alternatives.
const ordinalNames: Record<string, number> = {
  premier: 1, premiere: 1, second: 2, seconde: 2, deuxieme: 2, troisieme: 3, quatrieme: 4, cinquieme: 5,
  sixieme: 6, septieme: 7, huitieme: 8, neuvieme: 9, dixieme: 10,
};
export function planOccurrenceWasGiven(question: string, occurrence: number, label = "") {
  const text = normalized(prepareSentence(question));
  const ranks = saidNumbers(text).filter(({ kind, start }) => kind === "rank" ||
    ((kind === "reference" || kind === "plain") && /\b(?:n°|numero|occurrence|resultat|choix) ?$/u.test(text.slice(0, start))));
  const named = [...text.matchAll(/\b([a-z]+?)s?\b/gu)].filter(match => Object.hasOwn(ordinalNames, match[1]));
  const choices = [...ranks, ...named.map(match => ({ value: ordinalNames[match[1]], start: match.index, end: match.index + match[0].length }))];
  const [choice] = choices;
  if (choices.length !== 1 || choice.value !== occurrence || deniedBefore(text, choice.start)) return false;

  // « le deuxième WC » identifies the room. « les WC du deuxième étage » identifies the floor instead.
  const before = text.slice(0, choice.start).replace(/\b(?:n°|numero) ?$/u, "").trimEnd().match(/[a-z]+$/u)?.[0];
  const after = text.slice(choice.end).replace(/^ ?(?:e|er|re|ere|eme|ieme|nd|nde)s?\b/u, "").trimStart().match(/^[a-z]+/u)?.[0];
  const targets = new Set(["occurrence", "resultat", "choix", "repere", "emplacement", ...(normalized(label).match(/[a-z]+/gu) ?? [])]);
  if (!label || /\b(?:wc|toilettes?)\b/u.test(normalized(label))) ["wc", "toilette", "toilettes"].forEach(name => targets.add(name));
  return after ? targets.has(after) : !before || /^(?:le|la|les|du|au)$/u.test(before) || targets.has(before);
}

/**
 * The quantity a request says without ambiguity: its only number, in digits, neither signed nor a rank, a bound, a part
 * of a date, an alternative, a size or a reference (`saidNumbers`), with no negation before it in its clause
 * (`deniedBefore`: « ne saisis pas 40 » says none, « Non, saisis 40 » says 40). « 1200 » and « 1 200 » are 1200; a
 * decimal (« 12,5 ») never equals the tool's whole quantity. A request with two numbers (« entre 12 et 15 », « le 12/03 »,
 * « poste 4, saisis 12 ») says none.
 */
function saidQuantity(question: string) {
  const text = prepareSentence(question);
  const numbers = saidNumbers(text);
  const [only] = numbers;
  return numbers.length === 1 && only.kind === "plain" && !deniedBefore(text, only.start) ? only.value : null;
}

/**
 * The reason said: its words, the words of no other reason in the request (« un doublon ou une erreur de lecture »), and
 * no negation in their sentence, before or after them (« doublon, je ne crois pas »). A question reaches its answer: after
 * « C’est un doublon ? », the next sentence is read too (« Non. »). Nothing else is: « C’est un doublon. Ne touche pas aux
 * autres postes. » says Doublon.
 */
function saysReason(said: string, reason: ItemSetAsideReason) {
  const words = REASON_WORDS[reason].exec(said);
  if (!words) return false;
  const others = ITEM_SET_ASIDE_REASONS.filter((other) => other !== reason).some((other) => REASON_WORDS[other].test(said));
  let start = words.index;
  while (start > 0 && !SENTENCE_END.test(said[start - 1])) start -= 1;
  const sentenceEnd = (from: number) => {
    let end = from;
    while (end < said.length && !SENTENCE_END.test(said[end])) end += 1;
    return end;
  };
  let end = sentenceEnd(words.index + words[0].length);
  if (said[end] === "?") end = sentenceEnd(end + 1);
  return !others && !saysNegation(said.slice(start, words.index)) && !saysNegation(said.slice(words.index + words[0].length, end));
}

/**
 * The confirmation a request opens, from the tool's input. A reason or a quantity starts the dialog only when the member
 * said it in `question` (as typed or transcribed) without ambiguity (`saysReason`, `saidQuantity`): one read in a
 * document, made up, denied or among other numbers starts nothing. WebMCP passes no question: the agent acts for the
 * member in the browser, and the dialog still waits for the member.
 */
export function takeoffReviewPrepareAction(input: z.infer<typeof takeoffReviewPrepareTool.input>, itemId: string, question?: string) {
  const gesture = GESTURES[input.geste];
  const said = question === undefined ? null : normalized(question);
  const reason = gesture === "set_aside" && input.motif ? REASONS[input.motif] : undefined;
  const quantity = gesture === "enter_quantity" ? input.quantite : undefined;
  return {
    type: "prepare" as const, gesture, itemId,
    prefill: {
      ...(reason && (said === null || saysReason(said, reason)) ? { reason } : {}),
      ...(quantity !== undefined && (question === undefined || saidQuantity(question) === quantity) ? { quantity } : {}),
    },
  };
}
