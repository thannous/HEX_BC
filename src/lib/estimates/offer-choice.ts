import { preliminaryOffer } from "@/lib/estimates/preliminary";
import { z } from "zod";

import {
  normalizeProvisionalText,
  PROVISIONAL_QUANTITY_MESSAGES,
  PROVISIONAL_QUANTITY_TEXT,
  provisionalTextError,
} from "@/lib/estimates/provisional-quantity";
import { requiresStatusReason } from "@/lib/estimates/status-reason";
import { noteLength, noteText } from "@/lib/takeoff/rules/acceptance-note";
import { ESTIMATE_LINE_PRICING_STATUSES, type EstimateLinePricingStatus } from "@/lib/units/normalize";
import { UUID_PATTERN as UUID } from "@/lib/value-guards";

// TI-682, lot C, PR 4 (D10, D25, D28, D29): the written reserve in the offer. A « Non chiffrée » line leaves unpriced,
// and the offer says so in writing: an administrator declares the reserve on the line, with what it rests on. The tool
// records that basis; it does not verify it (there is no contract type in the tool, D29).
// The client reads « Non chiffrée » on the line and the « Précisions et limites de prestation » text, both already in
// client contract 2 and sealed. The basis, the code and the note never reach it: not the client contract, the seal,
// the PDF, the portal, the DPGF or standard workbooks, the purchase order; only the internal CSV.
// The database (migration *_estimate_line_offer_choice.sql, public.estimate_offer_choice_valid) refuses the same
// values; these rules let the editor and the route refuse them first. Codes and bases are provisional (pending the
// owner's agreement): kept equal to the SQL lists.
// PR 5 (migration *_estimate_line_provisional_quantity.sql): the kind « provisional_quantity », on a priced line whose
// quantity rests on a takeoff hypothesis. The same basis and note as a reserve (the same question of regularity in a
// public lump-sum contract), no code (why the quantity is an hypothesis is the marker's, what confirms it is
// to_confirm_by), and the two texts the client reads in the sentence (src/lib/estimates/provisional-quantity.ts).

/** The line status each kind of choice belongs to (the database clears a choice whose line leaves it). */
export const ESTIMATE_OFFER_CHOICE_LINE_STATUS = {
  reserve: "not_priced",
  provisional_quantity: "priced",
} as const satisfies Record<string, EstimateLinePricingStatus>;

export const ESTIMATE_OFFER_RESERVE_BASES = {
  private_estimate: "Devis privé (hors marché public)",
  indicative_quantities: "Quantités indicatives selon le règlement de la consultation",
} as const;

export type EstimateOfferReserveBasis = keyof typeof ESTIMATE_OFFER_RESERVE_BASES;

export const ESTIMATE_OFFER_RESERVE_BASIS_VALUES = Object.keys(ESTIMATE_OFFER_RESERVE_BASES) as [
  EstimateOfferReserveBasis, ...EstimateOfferReserveBasis[],
];

export const ESTIMATE_OFFER_RESERVE_CODES = {
  quantity_not_determinable: "Quantité impossible à établir sur les pièces",
  pending_survey: "À chiffrer après relevé",
  pending_buyer_answer: "Question posée à l'acheteur",
  other: "Autre motif (à préciser)",
} as const;

export type EstimateOfferReserveCode = keyof typeof ESTIMATE_OFFER_RESERVE_CODES;

export const ESTIMATE_OFFER_RESERVE_CODE_VALUES = Object.keys(ESTIMATE_OFFER_RESERVE_CODES) as [
  EstimateOfferReserveCode, ...EstimateOfferReserveCode[],
];

/** The note, in code points without the ASCII blanks at its ends, as the takeoff notes are measured. */
export const OFFER_CHOICE_NOTE = { min: 10, max: 500 } as const;

/** A raw note's bound in a request, before its business bounds. */
const REQUEST_NOTE_MAX = 2000;

/**
 * Shown when the reserve is declared (provisional wording, D28). The tool cannot tell a private estimate from a public
 * lump-sum contract: the administrator's declaration is the only basis it records.
 */
export const OFFER_RESERVE_WARNING =
  "En marché public à prix global et forfaitaire, une réserve peut rendre l'offre irrégulière. Ne la déclarez que pour "
  + "un devis privé, ou si le règlement de la consultation déclare les quantités indicatives ; sinon, posez la question "
  + "à l'acheteur.";

/**
 * Shown when a provisional quantity is declared (provisional wording): the same risk as a reserve, the client reads that
 * the quantity is not firm.
 */
export const OFFER_PROVISIONAL_QUANTITY_WARNING =
  "En marché public à prix global et forfaitaire, une quantité annoncée comme provisionnelle peut rendre l'offre "
  + "irrégulière. Ne la déclarez que pour un devis privé, ou si le règlement de la consultation déclare les quantités "
  + "indicatives ; sinon, posez la question à l'acheteur.";

export const OFFER_CHOICE_MESSAGES = {
  note: `La précision tient en ${OFFER_CHOICE_NOTE.min} à ${OFFER_CHOICE_NOTE.max} caractères.`,
  otherNote: `Le motif « Autre » se précise en ${OFFER_CHOICE_NOTE.min} à ${OFFER_CHOICE_NOTE.max} caractères.`,
  indicativeNote: "Des quantités indicatives se justifient par la référence de l'article du règlement de la consultation "
    + `(${OFFER_CHOICE_NOTE.min} à ${OFFER_CHOICE_NOTE.max} caractères).`,
} as const;

/** What an administrator declares for a reserve; the server adds its author and time. */
export type EstimateOfferReserveInput = {
  kind: "reserve";
  basis: EstimateOfferReserveBasis;
  code: EstimateOfferReserveCode;
  note: string | null;
};

/** What an administrator declares for a provisional quantity; the server adds its author and time. */
export type EstimateOfferProvisionalQuantityInput = {
  kind: "provisional_quantity";
  basis: EstimateOfferReserveBasis;
  note: string | null;
  /** What the quantity is established on, printed in the sentence: one line of 3 to 160 characters. */
  established_on: string;
  /** What will confirm it, printed in the sentence: one line of 3 to 160 characters. */
  to_confirm_by: string;
};

export type EstimateOfferChoiceInput = EstimateOfferReserveInput | EstimateOfferProvisionalQuantityInput;

type Decided = { decided_by: string; decided_at: string };

/** The choice as stored. */
export type EstimateOfferChoice = EstimateOfferChoiceInput & Decided;
export type EstimateOfferReserve = EstimateOfferReserveInput & Decided;
export type EstimateOfferProvisionalQuantity = EstimateOfferProvisionalQuantityInput & Decided;

/** Why a provisional quantity's texts cannot be saved once normalized, or null. */
export function provisionalQuantityTextsError(choice: { established_on?: string | null; to_confirm_by?: string | null }) {
  if (provisionalTextError(normalizeProvisionalText(choice.established_on)) !== null) {
    return { path: "established_on", message: PROVISIONAL_QUANTITY_MESSAGES.establishedOn } as const;
  }
  if (provisionalTextError(normalizeProvisionalText(choice.to_confirm_by)) !== null) {
    return { path: "to_confirm_by", message: PROVISIONAL_QUANTITY_MESSAGES.toConfirmBy } as const;
  }
  return null;
}

/** Why the choice cannot be saved (the database's checks, in its order), or null. */
export function offerChoiceError(choice: { basis: string; code?: string; note?: string | null }): string | null {
  const length = noteLength(choice.note ?? "");
  if (length === 0) {
    if (choice.code === "other") return OFFER_CHOICE_MESSAGES.otherNote;
    if (choice.basis === "indicative_quantities") return OFFER_CHOICE_MESSAGES.indicativeNote;
    return null;
  }
  if (length < OFFER_CHOICE_NOTE.min || length > OFFER_CHOICE_NOTE.max) {
    if (choice.code === "other") return OFFER_CHOICE_MESSAGES.otherNote;
    return choice.basis === "indicative_quantities" ? OFFER_CHOICE_MESSAGES.indicativeNote : OFFER_CHOICE_MESSAGES.note;
  }
  return null;
}

function normalizeOfferChoice<T extends { note?: string | null }>(choice: T): T & { note: string | null } {
  const note = noteText(choice.note ?? "");
  return { ...choice, note: note === "" ? null : note };
}

const reserveInputSchema = z.strictObject({
  kind: z.literal("reserve"),
  basis: z.enum(ESTIMATE_OFFER_RESERVE_BASIS_VALUES).meta({
    description: "Ce qui fonde la réserve, déclaré par l'administrateur (l'outil ne le vérifie pas).",
  }),
  code: z.enum(ESTIMATE_OFFER_RESERVE_CODE_VALUES),
  note: z.string().max(REQUEST_NOTE_MAX).nullable().optional().meta({
    description: `Précision interne, sans les blancs des deux bouts : ${OFFER_CHOICE_NOTE.min} à ${OFFER_CHOICE_NOTE.max} `
      + "caractères quand elle est donnée ; obligatoire pour le code other et pour la base indicative_quantities "
      + "(référence de l'article du règlement de la consultation).",
  }),
});

/**
 * What the administration route accepts: the kind, the basis, the code and an optional note. Parsed as stored (note
 * trimmed, null when empty). The author and the time are the server's.
 */
const provisionalTextSchema = (description: string) => z.string().max(REQUEST_NOTE_MAX).meta({
  description: `${description} Imprimé dans la phrase lue par le client : les blancs et retours à la ligne sont réduits à `
    + `une espace, puis ${PROVISIONAL_QUANTITY_TEXT.min} à ${PROVISIONAL_QUANTITY_TEXT.max} caractères, sans caractère `
    + "de contrôle ni caractère invisible.",
});

const provisionalQuantityInputSchema = z.strictObject({
  kind: z.literal("provisional_quantity"),
  basis: reserveInputSchema.shape.basis,
  note: reserveInputSchema.shape.note,
  established_on: provisionalTextSchema("Ce sur quoi la quantité est établie."),
  to_confirm_by: provisionalTextSchema("Ce selon quoi elle sera confirmée."),
});

export const estimateOfferChoiceInputSchema = z.discriminatedUnion("kind", [reserveInputSchema, provisionalQuantityInputSchema])
  .superRefine((choice, context) => {
    const message = offerChoiceError(choice);
    if (message) context.addIssue({ code: "custom", message, path: ["note"] });
    if (choice.kind !== "provisional_quantity") return;
    const textError = provisionalQuantityTextsError(choice);
    if (textError) context.addIssue({ code: "custom", message: textError.message, path: [textError.path] });
  })
  .transform((choice): EstimateOfferChoiceInput => {
    const normalized = normalizeOfferChoice(choice);
    return normalized.kind === "provisional_quantity"
      ? { ...normalized, established_on: normalizeProvisionalText(normalized.established_on),
        to_confirm_by: normalizeProvisionalText(normalized.to_confirm_by) }
      : normalized;
  })
  .meta({
    description: "Choix écrit dans l'offre (TI-682), sur une ligne d'une v3 brouillon. « reserve » : une ligne « Non "
      + "chiffrée » part non chiffrée, le texte « Précisions et limites de prestation » le dit. « provisional_quantity » : "
      + "une ligne chiffrée dont la quantité repose sur une hypothèse du métré part avec une quantité provisionnelle, "
      + "la phrase composée par l'outil doit figurer dans ce texte. Base, code et note restent internes.",
  });

const storedProvisionalTextSchema = z.string().refine((value) => provisionalTextError(value) === null);

/** The stored column, of the shape its CHECK constraint guarantees (estimate_offer_choice_valid). */
export const estimateOfferChoiceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("reserve"),
    basis: z.enum(ESTIMATE_OFFER_RESERVE_BASIS_VALUES),
    code: z.enum(ESTIMATE_OFFER_RESERVE_CODE_VALUES),
    note: z.string().nullable(),
    decided_by: z.string().regex(UUID),
    decided_at: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("provisional_quantity"),
    basis: z.enum(ESTIMATE_OFFER_RESERVE_BASIS_VALUES),
    note: z.string().nullable(),
    established_on: storedProvisionalTextSchema,
    to_confirm_by: storedProvisionalTextSchema,
    decided_by: z.string().regex(UUID),
    decided_at: z.string().min(1),
  }),
]);

/** The answer of the administration route: the line's choice and the new version token. */
export const estimateOfferChoiceReceiptSchema = z.strictObject({
  item: z.strictObject({
    id: z.string().uuid(),
    version_id: z.string().uuid(),
    pricing_status: z.enum(ESTIMATE_LINE_PRICING_STATUSES),
    offer_choice: estimateOfferChoiceSchema.nullable(),
  }),
  version: z.strictObject({
    id: z.string().uuid(),
    updated_at: z.string().min(1),
    content_revision: z.number().int().nonnegative(),
  }),
});

export type EstimateOfferChoiceReceipt = z.infer<typeof estimateOfferChoiceReceiptSchema>;

/** A stored choice, as read back: null when it is absent or not of the expected shape. */
export function readEstimateOfferChoice(value: unknown): EstimateOfferChoice | null {
  const parsed = estimateOfferChoiceSchema.safeParse(value);
  if (!parsed.success || offerChoiceError(parsed.data) !== null) return null;
  return { ...parsed.data, note: normalizeOfferChoice(parsed.data).note };
}

type OfferChoiceLine = {
  item_type?: string | null;
  pricing_status?: EstimateLinePricingStatus | string | null;
  offer_choice?: unknown;
};

/** The reserve a line leaves with: a readable reserve on a « Non chiffrée » line, else null (still to classify). */
export function readOfferReserve(line: OfferChoiceLine): EstimateOfferReserve | null {
  if (line.item_type === "section" || line.pricing_status !== ESTIMATE_OFFER_CHOICE_LINE_STATUS.reserve) return null;
  const choice = readEstimateOfferChoice(line.offer_choice);
  return choice?.kind === "reserve" ? choice : null;
}

/**
 * The reserve a DPGF import read in the file (« Réserve » in « PU de vente imposé HT »): the cell's text on a
 * « Non chiffrée » line that has no written reserve yet, else null. A mark of the source, never a reserve of the offer:
 * an administrator still declares the written reserve, with its basis, before the line leaves.
 */
export function readImportedReserveMark(line: OfferChoiceLine & { source_metadata?: unknown }): string | null {
  if (line.item_type === "section" || line.pricing_status !== ESTIMATE_OFFER_CHOICE_LINE_STATUS.reserve) return null;
  if (readOfferReserve(line) !== null) return null;
  const metadata = line.source_metadata;
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) return null;
  const record = metadata as Record<string, unknown>;
  if (record.dpgf_reserve !== true) return null;
  return typeof record.dpgf_reserve_text === "string" && record.dpgf_reserve_text.trim() !== ""
    ? record.dpgf_reserve_text.trim()
    : "Réserve";
}

/**
 * The provisional quantity a line leaves with: a readable one on a priced line (the database clears it when the line
 * leaves « Chiffrée » or loses its hypothesis marker), else null.
 */
export function readOfferProvisionalQuantity(line: OfferChoiceLine): EstimateOfferProvisionalQuantity | null {
  if (line.item_type === "section" || (line.pricing_status ?? "priced") !== ESTIMATE_OFFER_CHOICE_LINE_STATUS.provisional_quantity) {
    return null;
  }
  const choice = readEstimateOfferChoice(line.offer_choice);
  return choice?.kind === "provisional_quantity" ? choice : null;
}

/**
 * A line whose declared choice the application cannot read (send gate `offer_choice_unreadable`, client DPGF export):
 * read as unreadable by the line reader (`unreadableIds`, whose choice it hands over as null), or a choice that is no
 * readable provisional quantity on a line that is not « Non chiffrée » (one is already blocked until classified).
 * Engine 3 only: the caller checks the engine.
 */
export function hasUnreadableOfferChoice(
  line: OfferChoiceLine & { id: string },
  unreadableIds: ReadonlySet<string>,
): boolean {
  if (line.item_type === "section" || (line.pricing_status ?? "priced") === "not_priced") return false;
  return unreadableIds.has(line.id) || (line.offer_choice != null && readOfferProvisionalQuantity(line) === null);
}

/**
 * The line as the database leaves it after a status change (private.clear_estimate_item_offer_choice): a choice whose
 * line status no longer fits it is cleared, an unchanged status keeps it. Coming back to « Non chiffrée » never brings
 * a reserve back.
 */
export function applyOfferChoiceRules<T extends OfferChoiceLine>(previous: OfferChoiceLine, next: T): T {
  if (next.offer_choice == null || (next.pricing_status ?? "priced") === (previous.pricing_status ?? "priced")) return next;
  const choice = readEstimateOfferChoice(next.offer_choice);
  if (choice && ESTIMATE_OFFER_CHOICE_LINE_STATUS[choice.kind] === next.pricing_status) return next;
  return { ...next, offer_choice: null };
}

/** Whether the limits contain text other than the « Néant » placeholder for an offer with reservations. */
export function hasOfferLimitsText(exclusions: string | null | undefined): boolean {
  const content = preliminaryOffer(exclusions).limits.normalize("NFD").replace(/[^\p{L}\p{N}]+/gu, "");
  return content.length > 0 && content.toLowerCase() !== "neant";
}

export const OFFER_RESERVE_PARAGRAPH_INTRO = "Les prestations suivantes ne sont pas chiffrées dans la présente offre :";

/** The editable paragraph listing the reserved lines, by their titles. */
export function buildOfferReserveParagraph(titles: readonly string[]): string {
  const lines = titles.map((title) => title.trim()).filter((title) => title.length > 0);
  return [OFFER_RESERVE_PARAGRAPH_INTRO, ...lines.map((title) => `- ${title}`)].join("\n");
}

/** The limits text with the paragraph appended after what is already written (never replacing it). */
export function appendOfferReserveParagraph(exclusions: string | null | undefined, titles: readonly string[]): string {
  const paragraph = buildOfferReserveParagraph(titles);
  const current = (exclusions ?? "").trimEnd();
  return current.length > 0 ? `${current}\n\n${paragraph}` : paragraph;
}

/** The choice's basis and reason in one line, for the issuer (send window) and the internal CSV. */
export function describeOfferChoice(choice: EstimateOfferChoice): string {
  const basis = ESTIMATE_OFFER_RESERVE_BASES[choice.basis];
  const reason = choice.kind === "reserve"
    ? ESTIMATE_OFFER_RESERVE_CODES[choice.code]
    : `établie sur ${choice.established_on}, à confirmer selon ${choice.to_confirm_by}`;
  return choice.note ? `${basis} — ${reason} : ${choice.note}` : `${basis} — ${reason}`;
}

/** CSV « Réserve dans l'offre »: the reserve of a « Non chiffrée » line, empty otherwise. */
export function formatOfferChoice(line: OfferChoiceLine): string {
  const reserve = readOfferReserve(line);
  return reserve ? `Réserve — ${describeOfferChoice(reserve)}` : "";
}

/** CSV « Mention provisionnelle »: the provisional quantity of a priced line, empty otherwise. */
export function formatOfferProvisionalQuantity(line: OfferChoiceLine): string {
  const provisional = readOfferProvisionalQuantity(line);
  return provisional ? `Quantité provisionnelle — ${describeOfferChoice(provisional)}` : "";
}

export function hasOfferLineLabourInput(item: { h_mo?: number | null; h_mo_atelier?: number | null;
  h_mo_chantier?: number | null; h_mo_per_unit?: number | null; h_mo_atelier_per_unit?: number | null; h_mo_chantier_per_unit?: number | null }) {
  return [item.h_mo, item.h_mo_atelier, item.h_mo_chantier, item.h_mo_per_unit, item.h_mo_atelier_per_unit,
    item.h_mo_chantier_per_unit].some((value) => Number(value ?? 0) > 0);
}

export type OfferLineForDeletion = OfferChoiceLine & Parameters<typeof hasOfferLineLabourInput>[0] & {
  was_not_priced?: boolean | null;
  status_reason?: unknown;
  unit_price_ht_cents?: number | null;
};

/** A restored row needs its creation receipt only when the offer classification guard applies. */
export function requiresOfferLineDeletionProof(line: OfferLineForDeletion): boolean {
  if (line.item_type !== "line") return false;
  if (line.pricing_status === "not_priced") return !readOfferReserve(line);
  if (requiresStatusReason(line)) return true;
  if (line.was_not_priced && line.pricing_status === "priced" &&
      (line.unit_price_ht_cents ?? 0) < 2 && !hasOfferLineLabourInput(line)) return true;
  if (line.offer_choice == null) return false;
  const choice = readEstimateOfferChoice(line.offer_choice);
  return !choice || ESTIMATE_OFFER_CHOICE_LINE_STATUS[choice.kind] !== line.pricing_status;
}

export const OFFER_LINE_DELETE_BLOCKED_MESSAGE = "Classez la ligne non chiffrée avant de la supprimer. Un changement de statut peut demander un motif.";

export const OFFER_DATABASE_ERRORS: Readonly<Record<string, string>> = {
  ESTIMATE_OFFER_CLASSIFICATION_REQUIRED: "Complétez le classement et le chiffrage des lignes signalées avant l’envoi.",
  ESTIMATE_OFFER_LIMITS_REQUIRED: "Renseignez les précisions et limites de prestation avant l’envoi.",
};
