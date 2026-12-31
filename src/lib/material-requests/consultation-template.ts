import type { MaterialRequestDeliveryPlace } from "./contracts";
import { MATERIAL_REQUEST_QUOTE_MESSAGE_MAX } from "./quote-contracts";
import {
  buildConsultationMessage,
  consultationDeliveryText,
  consultationLineParts,
  consultationText,
  sumConsultationLines,
  type ConsultationLine,
} from "./consultation-message";
import { usualPackagingConditionnement } from "./usual-packaging";
import { createFieldTemplate, type FieldTemplate } from "@/lib/text/field-template";
import { foldText } from "@/lib/text/fold";

/**
 * A member's own layout of the consultation message (TI-691: « paramétrer le texte pour l’envoi fournisseur,
 * changer la mise en forme telle que l’on souhaite »). Each member keeps one template in their tenant; without one,
 * the message is today's, written by buildConsultationMessage. Pure: no network, no clock.
 *
 * Syntax, the same for both templates (the engine is src/lib/text/field-template.ts):
 *  - `{champ}` writes a field. Message fields: {affaire}, {fournisseur}, {lignes}, {livraison}. Line fields, written
 *    for each line in {lignes}: {quantité} (with its unit), {désignation}, {référence}, {ligne} (its number),
 *    {conditionnement} (TI-690: « 3 barres de 6 ml » when the quantity is a whole number of its article's usual
 *    packaging, in that packaging's unit; empty otherwise, see usual-packaging.ts). With or without accents, in any
 *    case. Anything else between braces is left as typed (the editor flags it).
 *  - `[ … ]` on one line is an optional part: it disappears when one of its fields is empty, else it is written
 *    without its brackets (« [ (réf. {référence})] »). Brackets around no known field are left as typed.
 *  - A line of the template whose fields outside brackets are all empty disappears (« {livraison} » when the place is
 *    unknown, « Chantier : {affaire} » without an affaire). In a line that writes a field, runs of spaces are folded
 *    and the line's ends are trimmed (its own indentation kept), so an empty field leaves no double space. Lines
 *    without a field are left exactly as typed, blank ones included.
 *
 * The competition rule holds whatever the template says: without references, {référence} is always empty and
 * {désignation} is the reference-free designation (« Article à préciser (ligne N) » when nothing else names the
 * article). In both variants, {désignation} includes the size, material and precision when present. Identical
 * lines share one item in their first line's position. {conditionnement} uses the item's total quantity.
 *
 * Fields may be written more than once (« Bonjour {fournisseur} … pour {fournisseur} »), except {lignes}: once at
 * most. The text written is checked against the recorded bound, never cut.
 */

export type ConsultationTemplate = { message: string; line: string };

const DEFAULT_DESIGNATION = "{désignation}[ (réf. {référence})]";
const DEFAULT_LINE_WITHOUT_QUANTITY_NUMBER = `- {quantité} ${DEFAULT_DESIGNATION}`;

export const DEFAULT_CONSULTATION_TEMPLATE: ConsultationTemplate = {
  message: "Bonjour, pouvez-vous me faire un prix[ pour l'affaire {affaire}] :\n{lignes}\n{livraison}\nMerci !",
  line: `- [{quantité} x ]${DEFAULT_DESIGNATION}`,
};

/**
 * Bounds of the templates (the database holds the same). The recorded message keeps its own bound
 * (MATERIAL_REQUEST_QUOTE_MESSAGE_MAX): the text a template writes is measured before it is copied or recorded, and
 * the screen refuses one over the bound and says so, without cutting it.
 */
export const CONSULTATION_MESSAGE_TEMPLATE_MAX = 2000;
export const CONSULTATION_LINE_TEMPLATE_MAX = 300;

export const CONSULTATION_MESSAGE_FIELDS = ["affaire", "fournisseur", "lignes", "livraison"] as const;
export const CONSULTATION_LINE_FIELDS = ["quantité", "désignation", "référence", "ligne", "conditionnement"] as const;
type TemplateKind = "message" | "line";

const FIELDS: Record<TemplateKind, readonly string[]> = {
  message: CONSULTATION_MESSAGE_FIELDS,
  line: CONSULTATION_LINE_FIELDS,
};
/** What each template must write once: the lines, and what each line asks for. */
const REQUIRED: Record<TemplateKind, string> = { message: "lignes", line: "désignation" };

const TEMPLATES: Record<TemplateKind, FieldTemplate<string>> = {
  message: createFieldTemplate(FIELDS.message),
  line: createFieldTemplate(FIELDS.line),
};

function renderTemplate(source: string, kind: TemplateKind, values: ReadonlyMap<string, string>): string {
  return TEMPLATES[kind].render(source, values);
}

type ConsultationMessageInput = {
  template: ConsultationTemplate;
  affaireName: string;
  supplierName: string;
  lines: readonly ConsultationLine[];
  withReferences: boolean;
  deliveryPlace: MaterialRequestDeliveryPlace | null;
};

export function renderConsultationMessage(input: ConsultationMessageInput): string {
  return renderPreparedConsultation({ ...input, lines: sumConsultationLines(input.lines, input.withReferences) }).message;
}

/** An estimate has already grouped articles by identity. Do not merge items with similar labels again. */
export function renderPreparedConsultation(input: ConsultationMessageInput, formatItems?: (items: string[]) => string) {
  const checkOptional = formatItems && !TEMPLATES.line.writtenOutsideOptionalParts(input.template.line, "quantité");
  let omittedQuantity = false;
  const items = input.lines
    .map((line) => {
      const parts = consultationLineParts(line, input.withReferences);
      // {quantité} can hold a unit alone. The default keeps it without the separator.
      const lineTemplate = input.template.line === DEFAULT_CONSULTATION_TEMPLATE.line && !parts.hasQuantityNumber
        ? DEFAULT_LINE_WITHOUT_QUANTITY_NUMBER
        : input.template.line;
      const values = new Map([
        ["quantité", parts.quantity ?? ""],
        ["désignation", parts.designation],
        ["référence", parts.reference ?? ""],
        ["ligne", String(line.position)],
        ["conditionnement", usualPackagingConditionnement(line, line.usualPackaging) ?? ""],
      ]);
      const rendered = renderTemplate(lineTemplate, "line", values);
      if (checkOptional && parts.quantity && !omittedQuantity) {
        // Change just this nonempty value. A hidden optional block is unaffected, even if the
        // same number occurs elsewhere in the designation or supplier reference.
        values.set("quantité", parts.quantity + "!");
        omittedQuantity = rendered === renderTemplate(lineTemplate, "line", values);
      }
      return rendered;
    });
  const message = renderTemplate(
    input.template.message,
    "message",
    new Map([
      ["affaire", consultationText(input.affaireName) ?? ""],
      ["fournisseur", consultationText(input.supplierName) ?? ""],
      ["lignes", formatItems ? formatItems(items) : items.filter(item => item.trim()).join("\n")],
      ["livraison", consultationDeliveryText(input.deliveryPlace) ?? ""],
    ]),
  )
    .replace(/^(?:[ \t]*\n)+/, "")
    .trimEnd();
  return { message, omittedQuantity };
}

/** The message for one supplier: the member's template when they have one, today's message otherwise. */
export function consultationMessage(input: {
  template: ConsultationTemplate | null;
  affaireName: string;
  supplierName: string;
  lines: readonly ConsultationLine[];
  withReferences: boolean;
  deliveryPlace: MaterialRequestDeliveryPlace | null;
}): string {
  if (!input.template) {
    return buildConsultationMessage({
      affaireName: input.affaireName,
      lines: input.lines,
      withReferences: input.withReferences,
      deliveryPlace: input.deliveryPlace,
    });
  }
  return renderConsultationMessage({ ...input, template: input.template });
}

export type ConsultationTemplateIssues = {
  /** Fields not known in this template, as typed: left as they are in the message. */
  unknown: string[];
  /** {lignes} written more than once (refused: the lines are written once at most; other fields may repeat). */
  duplicated: string[];
  /**
   * The field this template must write outside any optional part: {lignes} in the message, {désignation} in a line
   * (refused without it: inside brackets it would vanish with an empty field, and the articles with it).
   */
  missing: string[];
};

function issuesOf(source: string, kind: TemplateKind): ConsultationTemplateIssues {
  const template = TEMPLATES[kind];
  return {
    unknown: template.unknownFields(source),
    duplicated: [...template.fieldCounts(source).entries()]
      .filter(([field, count]) => field === "lignes" && count > 1)
      .map(([field]) => `{${field}}`),
    missing: template.writtenOutsideOptionalParts(source, REQUIRED[kind]) ? [] : [`{${REQUIRED[kind]}}`],
  };
}

/** Whether a template writes this field anywhere, optional parts included. */
function writtenAnywhere(source: string, kind: TemplateKind, field: string): boolean {
  return TEMPLATES[kind].fieldCounts(source).has(field);
}

/** What the editor flags (unknown fields) and what a save refuses ({lignes} twice, a required field missing). */
export function consultationTemplateIssues(template: ConsultationTemplate): {
  message: ConsultationTemplateIssues;
  line: ConsultationTemplateIssues;
} {
  return { message: issuesOf(template.message, "message"), line: issuesOf(template.line, "line") };
}

/** The refusals of a save, in the editor's words; empty when the template can be saved. */
export function consultationTemplateRefusals(template: ConsultationTemplate): string[] {
  const issues = consultationTemplateIssues(template);
  const sentences: string[] = [];
  for (const [kind, label] of [["message", "Le modèle du message"], ["line", "Le modèle de ligne"]] as const) {
    const { duplicated, missing } = issues[kind];
    if (missing.length > 0) {
      sentences.push(
        writtenAnywhere(template[kind], kind, REQUIRED[kind])
          ? `${label} doit écrire ${missing.join(", ")} hors des crochets : une partie entre crochets disparaît quand l’un de ses champs est vide.`
          : `${label} doit contenir ${missing.join(", ")}.`,
      );
    }
    if (duplicated.length > 0) {
      sentences.push(`${label} écrit ${duplicated.join(", ")} plusieurs fois : les lignes s’écrivent une fois au plus.`);
    }
  }
  return sentences;
}

/** Case and accents aside, letters and digits only: « NA–4471 », « na 4471 » and « NA-4471 » read the same. */
function foldedCode(value: string): string {
  return foldText(value).replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Separators a reference may be retyped with between its letter and digit chunks. */
const REFERENCE_SEPARATOR = "[\\s\\-–—./_]*";

/**
 * The references known for the lines (the technician's, the article's, the usual supplier's) that a competition
 * text names: a word the member typed in their template or in a retouch. Compared folded (case, accents aside), its
 * chunks of letters and digits joined by any separator or none (« NA 4471 », « na4471 », « NA–4471 » for
 * « NA-4471 »), whole words only. A reference shorter than 4 characters once folded, or without a digit, is not
 * looked for (« 50 » would match « DN 50 »). The screen warns and lets the member go on: retouching stays free.
 */
export function competitionReferenceLeaks(message: string, references: readonly (string | null | undefined)[]): string[] {
  const text = foldText(message);
  const found: string[] = [];
  const seen = new Set<string>();
  for (const reference of references) {
    const known = consultationText(reference);
    if (!known) continue;
    const code = foldedCode(known);
    if (code.length < 4 || !/\p{N}/u.test(code) || seen.has(code)) continue;
    const chunks = foldText(known).match(/\p{L}+|\p{N}+/gu) ?? [];
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${chunks.join(REFERENCE_SEPARATOR)}(?![\\p{L}\\p{N}])`, "u");
    if (pattern.test(text)) {
      seen.add(code);
      found.push(known);
    }
  }
  return found;
}

/**
 * Why the text shown cannot be copied nor recorded, or null. Counted as the API counts it
 * (MATERIAL_REQUEST_QUOTE_MESSAGE_MAX, in UTF-16 units: an emoji counts two), never cut.
 */
export function consultationMessageProblem(message: string): string | null {
  if (message.trim().length === 0) return "Le message est vide : écrivez-le ou rétablissez le texte généré.";
  if (message.length > MATERIAL_REQUEST_QUOTE_MESSAGE_MAX) {
    return `Le message dépasse ${MATERIAL_REQUEST_QUOTE_MESSAGE_MAX.toLocaleString("fr-FR").replace(/\s/g, " ")} caractères (${message.length.toLocaleString("fr-FR").replace(/\s/g, " ")}) : raccourcissez-le ou votre modèle, ou consultez ce fournisseur en deux fois.`;
  }
  return null;
}
