import { z } from "zod";

import { itemDpgfProposalSchema } from "@/lib/takeoff/item-dpgf-proposal";
import { ITEM_SET_ASIDE_REASONS, type ItemSetAsideReason } from "@/lib/takeoff/item-table";
import { ITEM_SET_ASIDE_REASON_LABELS } from "@/lib/takeoff/item-table-labels";

import { deniedBefore, prepareSentence, saidNumbers, saysNegation } from "./said-numbers";

/**
 * The guided review of the takeoff's gaps (TI-745), declared once for WebMCP, the written assistant and the voice. The
 * page acts: it filters the gaps to verify, opens an item's detail, moves to the next one or opens one of the detail's own
 * confirmations, filled. Nothing here writes: the member confirms in the dialog, as with the detail's keys.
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

const prefillSchema = z.strictObject({
  dpgf: itemDpgfProposalSchema.optional(),
  reason: z.enum(ITEM_SET_ASIDE_REASONS).optional(),
  quantity: z.number().int().positive().max(TAKEOFF_REVIEW_QUANTITY_MAX).optional(),
});
export const takeoffReviewActionSchema = z.discriminatedUnion("type", [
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
