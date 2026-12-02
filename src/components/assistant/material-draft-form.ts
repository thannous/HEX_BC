import type { MaterialLineReviewRow } from "@/components/material-requests/MaterialLineReviewFields";
import {
  ASSISTANT_MATERIAL_DRAFT_MAX_LINES, type AssistantMaterialCorrection, type AssistantMaterialDraft,
  type AssistantMaterialDraftView, type AssistantMaterialSubmit,
} from "@/lib/assistant/workflow-contract";
import { formatDecimalInput } from "@/lib/numeric-input/parsers";

/**
 * A line of the draft: the review row of TI-740 and the figures the model proposed. `line.quantity_doubtful` and
 * `dimensionToCheck` say that a proposed figure was not found in the request and not yet marked checked; the doubt
 * holds while the field still shows that figure. `was` is the quantity a dictated correction replaced, shown struck.
 * Kept in memory only.
 */
export type DraftRow = MaterialLineReviewRow & { proposed: string; proposedDimension: string; dimensionToCheck: boolean; was?: string };
export type DraftForm = { technicianId: string; neededOn: string; urgent: boolean; rows: DraftRow[] };
/** What the last correction did, or why it did nothing (TI-744): one sentence, and the lines it changed or added. */
export type DraftCorrection = { message: string; modified: number[]; added: number[]; applied: boolean };
/** What the member did on the card, kept by the chatbox when the card is drawn in another conversation. */
export type KeptDraft = {
  form: DraftForm; current: number | null; saved: string | null; recoveryStep: "pending" | "missing" | "editing"; nextId: number;
  /** The confirmation under way or waiting, kept with the card: the tab's copy goes once the request is saved. */
  attempt: AssistantMaterialSubmit | null; error?: string;
  /** How many corrections reached this card, and the last one's report: a drawing reloads its form when it grows. */
  corrections?: number; correction?: DraftCorrection;
};

type ProposedLine = AssistantMaterialDraft["draft"]["lines"][number];

function draftRow(id: number, { productType, quantity, unit, dimension, check }: Omit<ProposedLine, "check"> & { check: ProposedLine["check"] | null }): DraftRow {
  const typed = quantity === null ? "" : formatDecimalInput(quantity);
  return {
    id, quantity: typed, proposed: typed, proposedDimension: dimension ?? "", dimensionToCheck: check?.dimension === "not_found",
    line: {
      product_type: productType, unit: unit ?? undefined, dimension: dimension ?? undefined,
      ...(check?.quantity === "not_found" ? { quantity_doubtful: true } : {}),
    },
  };
}

export function initialDraftForm({ draft }: AssistantMaterialDraft, attempt: AssistantMaterialSubmit | undefined): DraftForm {
  const rows = attempt ? attempt.lines.map((line) => ({ ...line, check: null })) : draft.lines;
  return {
    technicianId: (attempt ? attempt.technicianId : draft.technicianId) ?? "",
    neededOn: (attempt ? attempt.neededOn : draft.neededOn) ?? "",
    urgent: attempt ? attempt.urgent : draft.urgent,
    rows: rows.map((line, id) => draftRow(id, line)),
  };
}

/**
 * A card no drawing recorded yet: its form as the model proposed it or, with a save of its affaire waiting in the tab,
 * that save's confirmation (a card of recovery). The card starts from it, and so does a correction that reaches the
 * card before it is drawn: what the page records for the card is always what the card would show.
 */
export function initialKeptDraft(workflow: AssistantMaterialDraft, attempt?: AssistantMaterialSubmit): KeptDraft {
  const form = initialDraftForm(workflow, attempt);
  return { form, current: null, saved: null, recoveryStep: "pending", nextId: form.rows.length, attempt: attempt ?? null };
}

/** What the card shows of its lines, as a question carries it: each line's identity and article, in their order. */
export function draftView(cardId: string, form: DraftForm): AssistantMaterialDraftView {
  return { id: cardId, lines: form.rows.map(({ id, line }) => ({ id, productType: (line.product_type ?? "").trim().slice(0, 200) })) };
}

function sameView(first: AssistantMaterialDraftView, second: AssistantMaterialDraftView) {
  return first.id === second.id && first.lines.length === second.lines.length
    && first.lines.every((line, index) => line.id === second.lines[index].id && line.productType === second.lines[index].productType);
}

const NOTHING = "Rien n’a changé : ";

function dayOf(date: string | null) {
  return date ? date.split("-").reverse().join("/") : "sans date";
}

/**
 * Applies a correction (TI-744) to the draft the card holds, all or nothing. Nothing is applied to another card, a
 * saved one, one whose save is under way or waits, one whose lines changed since the question left (identity, order
 * or article), nor to a line the member has open in edition: the card says why. The other lines, and the doubts the
 * member lifted there, stay as they are. A quantity or size said is to check unless the server found it in the words
 * of the request. Nothing is saved.
 */
export function applyMaterialCorrection(kept: KeptDraft, correction: AssistantMaterialCorrection, card: {
  id: string; projectId: string; saved: boolean; pending: boolean;
}): { kept: KeptDraft; applied: boolean } {
  const corrections = (kept.corrections ?? 0) + 1;
  const refuse = (reason: string) => ({
    kept: { ...kept, corrections, correction: { message: NOTHING + reason, modified: [], added: [], applied: false } }, applied: false,
  });
  if (correction.projectId !== card.projectId || correction.seen.id !== card.id) return refuse("cette correction visait un brouillon remplacé depuis.");
  if (card.saved || kept.saved) return refuse("ce brouillon est déjà enregistré.");
  if (card.pending || kept.attempt) return refuse("un enregistrement de ce brouillon est en cours ou attend. Retrouvez la demande ou abandonnez l’enregistrement d’abord.");
  if (!sameView(draftView(card.id, kept.form), correction.seen)) return refuse("le brouillon a changé depuis la demande. Redites la correction.");
  const rank = (lineId: number) => kept.form.rows.findIndex(({ id }) => id === lineId) + 1;
  const aimed = correction.operations.flatMap((operation) => operation.type === "add" ? [] : [operation.lineId]);
  const twice = aimed.find((lineId, index) => aimed.indexOf(lineId) !== index);
  if (twice !== undefined) return refuse(`la correction vise deux fois la ligne ${rank(twice)}.`);
  if (kept.current !== null && aimed.includes(kept.current)) {
    return refuse(`la ligne ${rank(kept.current)} est ouverte en modification. Refermez-la, puis redites la correction.`);
  }
  const adding = correction.operations.filter(({ type }) => type === "add").length;
  const removing = correction.operations.filter(({ type }) => type === "remove").length;
  if (kept.form.rows.length + adding - removing > ASSISTANT_MATERIAL_DRAFT_MAX_LINES) {
    return refuse(`une demande compte au plus ${ASSISTANT_MATERIAL_DRAFT_MAX_LINES} lignes.`);
  }

  let rows = [...kept.form.rows];
  let nextId = kept.nextId;
  const modified: number[] = [];
  const added: number[] = [];
  const said: string[] = [];
  let toCheck = false;
  for (const operation of correction.operations) {
    if (operation.type === "add") {
      const row = draftRow(nextId++, operation.line);
      rows.push(row);
      added.push(row.id);
      toCheck ||= operation.line.check.quantity === "not_found" || operation.line.check.dimension === "not_found";
      said.push(`ligne ajoutée : ${operation.line.productType}`);
      continue;
    }
    const index = rows.findIndex(({ id }) => id === operation.lineId);
    const row = rows[index];
    if (operation.type === "remove") {
      rows = rows.filter(({ id }) => id !== operation.lineId);
      said.push(`ligne ${rank(operation.lineId)} retirée : ${row.line.product_type || "article à préciser"}`);
      continue;
    }
    const next: DraftRow = { ...row, line: { ...row.line } };
    const parts: string[] = [];
    if (operation.productType !== undefined) {
      next.line.product_type = operation.productType;
      parts.push(`article « ${operation.productType} »`);
    }
    if (operation.quantity) {
      const typed = formatDecimalInput(operation.quantity.value);
      next.was = row.quantity.trim() && row.quantity.trim() !== typed ? row.quantity.trim() : undefined;
      next.quantity = typed;
      next.proposed = typed;
      if (operation.quantity.check === "not_found") next.line.quantity_doubtful = true;
      else delete next.line.quantity_doubtful;
      toCheck ||= operation.quantity.check === "not_found";
      parts.push(`quantité ${typed}`);
    }
    if (operation.unit !== undefined) {
      next.line.unit = operation.unit ?? undefined;
      parts.push(operation.unit === null ? "sans unité" : `unité ${operation.unit}`);
    }
    if (operation.dimension) {
      next.line.dimension = operation.dimension.value ?? undefined;
      next.proposedDimension = operation.dimension.value ?? "";
      next.dimensionToCheck = operation.dimension.check === "not_found";
      toCheck ||= operation.dimension.check === "not_found";
      parts.push(operation.dimension.value === null ? "sans dimension" : `dimension ${operation.dimension.value}`);
    }
    rows[index] = next;
    modified.push(next.id);
    said.push(`ligne ${rank(operation.lineId)} : ${parts.join(", ")}`);
  }
  const form = { ...kept.form, rows };
  if (correction.urgent !== undefined) {
    form.urgent = correction.urgent;
    said.push(`urgent : ${correction.urgent ? "oui" : "non"}`);
  }
  if (correction.neededOn !== undefined) {
    form.neededOn = correction.neededOn ?? "";
    said.push(`nécessaire le : ${dayOf(correction.neededOn)}`);
  }
  if (correction.technicianId !== undefined) {
    form.technicianId = correction.technicianId;
    said.push("technicien changé");
  }
  const message = `Correction appliquée — ${said.join(" · ")}.`
    + (toCheck ? " Une valeur dite ne se retrouve pas en chiffres dans la demande : à vérifier." : "");
  return { kept: { ...kept, form, nextId, corrections, correction: { message, modified, added, applied: true } }, applied: true };
}
