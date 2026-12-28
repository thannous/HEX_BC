import { clientText } from "@/lib/text/client-text";
import {
  CUSTOMER_CONTACT_CIVILITY_LABELS,
  type CustomerContactCivility,
} from "@/lib/customers/contracts";
import { createFieldTemplate } from "@/lib/text/field-template";
import { foldText } from "@/lib/text/fold";

/**
 * The mail that goes with a quote sent to the client who asked for it (TI-859): a subject and a body prepared from
 * templates, which the member copies into their own mailbox. Nothing is sent from here. Pure: no network, no clock.
 *
 * One template per document type (a « Préchiffrage » stays indicative and asks for no signature; a « Devis » is the
 * firm offer). Each text follows, field by field, the member's own, else their company's, else the standard French
 * text below. The syntax is the consultation message's (src/lib/text/field-template.ts): `{champ}` writes a field,
 * `[ … ]` is an optional part that disappears when one of its fields is empty, a line whose fields are all empty
 * disappears.
 *
 * The fields are a closed list: the contact, the affaire, the document and its issuer. No amount, cost, margin or
 * technical identifier can be written by a template. A `{…}` that names no field, a brace left open and a bracket
 * without its pair are refused when a template is saved, so no unresolved tag reaches a message.
 *
 * {salutation} greets by « Bonjour Madame Martin » when the contact's civility and family name are known, and by
 * « Bonjour » alone otherwise: a mail never guesses a civility, and never opens without a greeting.
 */

export const CLIENT_MAIL_DOCUMENT_TYPES = ["preliminary", "quote"] as const;
export type ClientMailDocumentType = (typeof CLIENT_MAIL_DOCUMENT_TYPES)[number];

export const CLIENT_MAIL_DOCUMENT_LABELS: Record<ClientMailDocumentType, string> = {
  preliminary: "Préchiffrage",
  quote: "Devis",
};

export const CLIENT_MAIL_FIELDS = [
  "salutation",
  "civilité",
  "nom du contact",
  "prénom du contact",
  "client",
  "affaire",
  "objet des travaux",
  "numéro de devis",
  "version",
  "type de document",
  "émetteur",
  "fonction émetteur",
  "téléphone émetteur",
  "e-mail émetteur",
  "entreprise",
  "signature",
] as const;
export type ClientMailField = (typeof CLIENT_MAIL_FIELDS)[number];

/** What the variable picker calls each field. */
export const CLIENT_MAIL_FIELD_LABELS: Record<ClientMailField, string> = {
  salutation: "Salutation (Bonjour Madame Martin)",
  "civilité": "Civilité du contact",
  "nom du contact": "Nom du contact",
  "prénom du contact": "Prénom du contact",
  client: "Client",
  affaire: "Nom de l’affaire",
  "objet des travaux": "Objet des travaux",
  "numéro de devis": "Numéro de devis",
  version: "Version",
  "type de document": "Type de document",
  "émetteur": "Nom de l’émetteur",
  "fonction émetteur": "Fonction de l’émetteur",
  "téléphone émetteur": "Téléphone de l’émetteur",
  "e-mail émetteur": "E-mail de l’émetteur",
  entreprise: "Entreprise",
  signature: "Signature",
};

export type ClientMailPart = "subject" | "body" | "signature";

/** Bounds of the templates (the database holds the same), counted in characters. */
export const CLIENT_MAIL_MAX: Record<ClientMailPart, number> = { subject: 200, body: 4000, signature: 600 };

const PART_LABELS: Record<ClientMailPart, string> = {
  subject: "L’objet",
  body: "Le corps du message",
  signature: "La signature",
};

/** {signature} is written by the body only: a subject is one line, and a signature does not hold itself. */
export function clientMailFieldsOf(part: ClientMailPart): readonly ClientMailField[] {
  return part === "body" ? CLIENT_MAIL_FIELDS : CLIENT_MAIL_FIELDS.filter((field) => field !== "signature");
}

const ENGINE = createFieldTemplate(CLIENT_MAIL_FIELDS);

export type ClientMailTexts = { subject: string; body: string; signature: string };

const STANDARD_SUBJECT = "{affaire} - {type de document}[ {numéro de devis}][ ({objet des travaux})]";
const STANDARD_GREETING = "{salutation},";
const STANDARD_CLOSING = "Bien cordialement,\n\n{signature}";

/** The standard French texts, used where neither the member nor their company wrote one. */
export const STANDARD_CLIENT_MAIL: Record<ClientMailDocumentType, Pick<ClientMailTexts, "subject" | "body">> = {
  preliminary: {
    subject: STANDARD_SUBJECT,
    body: [
      STANDARD_GREETING,
      "Vous trouverez ci-joint notre préchiffrage[ {numéro de devis}] pour le projet {affaire}[ ({objet des travaux})].",
      "Cette estimation est indicative et ne nous engage pas. Je reste à votre disposition pour toute question et pour préciser avec vous les éléments nécessaires à l'établissement du devis définitif.",
      STANDARD_CLOSING,
    ].join("\n\n"),
  },
  quote: {
    subject: STANDARD_SUBJECT,
    body: [
      STANDARD_GREETING,
      "Vous trouverez ci-joint notre devis[ {numéro de devis}] pour le projet {affaire}[ ({objet des travaux})].",
      "Je reste à votre disposition pour toute question ou précision sur cette proposition.",
      STANDARD_CLOSING,
    ].join("\n\n"),
  },
};

/** The issuer as the document shows them: name, role, phone, each on its line when known. */
export const STANDARD_CLIENT_MAIL_SIGNATURE = "{émetteur}\n{fonction émetteur}\n{téléphone émetteur}";

/** What a save refuses for one text, in the editor's words; empty when it can be saved. */
export function clientMailTextRefusals(part: ClientMailPart, text: string): string[] {
  const label = PART_LABELS[part];
  const sentences: string[] = [];
  if (!/\S/.test(text)) return [`${label} ne peut pas être vide.`];
  if (text.length > CLIENT_MAIL_MAX[part]) sentences.push(`${label} : ${CLIENT_MAIL_MAX[part]} caractères au plus.`);
  if (text.includes("\u0000")) sentences.push(`${label} contient un caractère invalide.`);
  if (part === "subject" && /[\r\n]/.test(text)) sentences.push("L’objet tient sur une seule ligne.");
  const unknown = ENGINE.unknownFields(text);
  if (unknown.length > 0) {
    sentences.push(
      `${label} contient ${unknown.length > 1 ? "des champs inconnus" : "un champ inconnu"} : ${unknown.join(", ")}. Choisissez un champ de la liste ou retirez les accolades.`,
    );
  }
  const stray = ENGINE.strayMarks(text);
  if (stray.brace) sentences.push(`${label} contient une accolade isolée : un champ s’écrit en entier, comme {affaire}.`);
  if (stray.bracket) sentences.push(`${label} contient un crochet sans son pendant : un passage facultatif s’écrit [ … ], sans crochets à l’intérieur.`);
  if (part !== "body" && ENGINE.fieldCounts(text).has("signature")) {
    sentences.push("{signature} ne s’écrit que dans le corps du message.");
  }
  return sentences;
}

export type ClientMailContact = {
  civility: CustomerContactCivility | null;
  firstName: string | null;
  lastName: string | null;
};

export type ClientMailIssuer = { name: string; role: string | null; phone: string | null; email: string | null };

/** What the fields read: the document and its people, nothing internal. */
export type ClientMailFacts = {
  documentType: ClientMailDocumentType;
  contact: ClientMailContact | null;
  clientName: string | null;
  affaireName: string;
  /** The lot or scope of works of the affaire. */
  workSubject: string | null;
  /** The quote number of this version, from the company's nomenclature. */
  estimateReference: string | null;
  versionNumber: number;
  issuer: ClientMailIssuer;
  companyName: string | null;
};

function oneLine(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

/** The value of every field but {signature}, on one line each; empty when unknown. */
function clientMailValues(facts: ClientMailFacts): Map<ClientMailField, string> {
  const civility = facts.contact?.civility ? CUSTOMER_CONTACT_CIVILITY_LABELS[facts.contact.civility] : "";
  const lastName = oneLine(facts.contact?.lastName);
  return new Map<ClientMailField, string>([
    ["salutation", civility && lastName ? `Bonjour ${civility} ${lastName}` : "Bonjour"],
    ["civilité", civility],
    ["nom du contact", lastName],
    ["prénom du contact", oneLine(facts.contact?.firstName)],
    ["client", oneLine(facts.clientName)],
    ["affaire", clientText(oneLine(facts.affaireName))],
    ["objet des travaux", clientText(oneLine(facts.workSubject))],
    ["numéro de devis", oneLine(facts.estimateReference)],
    ["version", Number.isFinite(facts.versionNumber) ? `V${Math.max(1, Math.trunc(facts.versionNumber))}` : ""],
    ["type de document", CLIENT_MAIL_DOCUMENT_LABELS[facts.documentType]],
    ["émetteur", oneLine(facts.issuer.name)],
    ["fonction émetteur", clientText(oneLine(facts.issuer.role))],
    ["téléphone émetteur", oneLine(facts.issuer.phone)],
    ["e-mail émetteur", oneLine(facts.issuer.email)],
    ["entreprise", oneLine(facts.companyName)],
  ]);
}

export type RenderedClientMail = {
  subject: string;
  body: string;
  /** Fields the texts ask for that have no value here, in the list's order: the screen says where to fill each. */
  missing: ClientMailField[];
};

function tidyBody(text: string): string {
  return text.replace(/^(?:[ \t]*\n)+/, "").replace(/\n{3,}/g, "\n\n").trimEnd();
}

/** Stands for the signature while the body is written; never part of a text. */
const SIGNATURE_MARK = "\u0001";

/**
 * The body with the signature where {signature} stands, each of its lines under the mark's own indentation. When the
 * line just above already says the signature's first line (« Camille Durand » typed before {signature}, or a
 * signature that opens with the body's own « Bien cordialement, »), that line is not written a second time; the rest
 * of the signature always is.
 */
function writeSignature(marked: string, signature: string): string {
  const lines = signature.split("\n").map((line) => line.trimEnd());
  while (lines.length > 0 && !lines[0].trim()) lines.shift();
  const above = marked.slice(0, Math.max(0, marked.indexOf(SIGNATURE_MARK))).split("\n").findLast((line) => line.trim()) ?? "";
  if (lines.length > 0 && foldText(above.trim()) === foldText(lines[0].trim())) {
    lines.shift();
    while (lines.length > 0 && !lines[0].trim()) lines.shift();
  }
  return marked
    .split("\n")
    .flatMap((line) => {
      if (!line.includes(SIGNATURE_MARK)) return [line];
      const indentation = line.trimStart().startsWith(SIGNATURE_MARK) ? /^[ \t]*/.exec(line)?.[0] ?? "" : "";
      const written = line.replaceAll(SIGNATURE_MARK, lines.join(`\n${indentation}`));
      return written.trim() ? [written] : [];
    })
    .join("\n");
}

/**
 * The subject and the body the texts write for these facts. The subject is one line. In the body, a vanished line
 * leaves one blank line at most, and the signature is written where {signature} stands.
 */
export function renderClientMail(texts: ClientMailTexts, facts: ClientMailFacts): RenderedClientMail {
  const values = clientMailValues(facts);
  const subject = ENGINE.render(texts.subject, values).replace(/\s+/g, " ").trim();
  const bodyFields = ENGINE.fieldCounts(texts.body);
  const asksSignature = bodyFields.has("signature");
  const marked = ENGINE.render(
    texts.body.replaceAll(SIGNATURE_MARK, ""),
    new Map<string, string>([...values, ["signature", SIGNATURE_MARK]]),
  );
  const body = asksSignature ? writeSignature(marked, ENGINE.render(texts.signature, values)) : marked;

  const asked = new Set<ClientMailField>([
    ...ENGINE.fieldCounts(texts.subject).keys(),
    ...bodyFields.keys(),
    ...(asksSignature ? ENGINE.fieldCounts(texts.signature).keys() : []),
  ]);
  // {salutation} is never empty, but it greets by name only with these two.
  if (asked.has("salutation")) for (const field of ["civilité", "nom du contact"] as const) asked.add(field);
  const missing = CLIENT_MAIL_FIELDS.filter((field) => field !== "signature" && asked.has(field) && !values.get(field));
  return { subject, body: tidyBody(body), missing };
}

/** Invented facts for the previews of the template editors. */
export const SAMPLE_CLIENT_MAIL_FACTS: Omit<ClientMailFacts, "documentType"> = {
  contact: { civility: "madame", firstName: "Jeanne", lastName: "Martin" },
  clientName: "Régie des Rives",
  affaireName: "Centre technique des Rives",
  workSubject: "Réseau incendie",
  estimateReference: "ABC-DEV-2612-123",
  versionNumber: 1,
  issuer: { name: "Camille Durand", role: "Chargée d'affaires", phone: "01 23 45 67 89", email: "camille.durand@exemple.fr" },
  companyName: "Tuyauterie des Rives",
};
