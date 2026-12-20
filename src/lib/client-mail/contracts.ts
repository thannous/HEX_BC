import { z } from "zod";

import {
  CLIENT_MAIL_DOCUMENT_TYPES,
  STANDARD_CLIENT_MAIL,
  STANDARD_CLIENT_MAIL_SIGNATURE,
  clientMailTextRefusals,
  type ClientMailContact,
  type ClientMailDocumentType,
  type ClientMailIssuer,
  type ClientMailPart,
  type ClientMailTexts,
} from "./template";

/**
 * The client mail templates as the screens and the server actions carry them (TI-859). A text left null is not
 * written at that level: the member's follows their company's, which follows the standard text. Neither record names
 * its tenant, its member or its author: the database sets them.
 */

/** The section of « Mon profil » where a member edits their own templates. */
export const CLIENT_MAIL_SETTINGS_ANCHOR = "mail-client";

export const CLIENT_MAIL_TEMPLATE_KEYS = ["preliminary_subject", "preliminary_body", "quote_subject", "quote_body"] as const;
export type ClientMailTemplateKey = (typeof CLIENT_MAIL_TEMPLATE_KEYS)[number];
export type ClientMailTemplateRecord = Record<ClientMailTemplateKey, string | null>;
export type ClientMailPersonalRecord = ClientMailTemplateRecord & { signature: string | null };

export type ClientMailTemplates = {
  /** The company these templates were read in: a save names it, and is refused once the member works in another. */
  tenant_id: string;
  personal: ClientMailPersonalRecord | null;
  company: ClientMailTemplateRecord | null;
  /** The caller administers their active tenant: the company templates are theirs to change. */
  can_edit_company: boolean;
  /** False where the templates are not installed yet (migration not applied): the standard texts apply. */
  available: boolean;
};

/** The part of the mail each text of a template writes. */
export const PART_OF_KEY: Record<ClientMailTemplateKey | "signature", ClientMailPart> = {
  preliminary_subject: "subject", preliminary_body: "body", quote_subject: "subject", quote_body: "body", signature: "signature",
};

export function clientMailTemplateKey(type: ClientMailDocumentType, part: "subject" | "body"): ClientMailTemplateKey {
  return `${type}_${part}`;
}

/** A text of a template: null to follow the level above; Windows line ends folded; checked in the editor's words. */
function templateText(key: ClientMailTemplateKey | "signature") {
  return z
    .string()
    .nullable()
    .transform((value) => (value === null ? null : value.replace(/\r\n?/g, "\n")))
    .superRefine((value, context) => {
      if (value === null) return;
      for (const message of clientMailTextRefusals(PART_OF_KEY[key], value)) context.addIssue({ code: "custom", message });
    });
}

const templateShape = {
  preliminary_subject: templateText("preliminary_subject"),
  preliminary_body: templateText("preliminary_body"),
  quote_subject: templateText("quote_subject"),
  quote_body: templateText("quote_body"),
};

export const clientMailCompanyInputSchema = z.object(templateShape).strict();
export const clientMailPersonalInputSchema = z.object({ ...templateShape, signature: templateText("signature") }).strict();
export type ClientMailCompanyInput = z.infer<typeof clientMailCompanyInputSchema>;
export type ClientMailPersonalInput = z.infer<typeof clientMailPersonalInputSchema>;

/** The company a settings screen read its templates in. */
export const clientMailTenantSchema = z.string("Entreprise invalide.").uuid("Entreprise invalide.");

export const clientMailPreparationInputSchema = z.object({ versionId: z.string().uuid("Version de devis invalide.") }).strict();

/** Whether a record writes nothing: saving it is resetting its level. */
export function isEmptyClientMailRecord(record: Partial<ClientMailPersonalRecord>): boolean {
  return Object.values(record).every((value) => value === null || value === undefined);
}

export type ClientMailSource = "personal" | "company" | "standard";
export type ResolvedClientMailText = { text: string; source: ClientMailSource };
export type ResolvedClientMailTexts = Record<ClientMailPart, ResolvedClientMailText>;

function firstText(candidates: readonly [ClientMailSource, string | null | undefined][]): ResolvedClientMailText {
  for (const [source, text] of candidates) {
    if (typeof text === "string" && /\S/.test(text)) return { text, source };
  }
  throw new Error("client mail: no standard text");
}

/**
 * The texts in force for one document type, each from the member's own template, else their company's, else the
 * standard. `personalSignature: false` leaves the member's signature aside: the document was issued by someone else,
 * and its mail is signed by the issuer the document shows.
 */
export function resolveClientMailTexts(
  type: ClientMailDocumentType,
  templates: Pick<ClientMailTemplates, "personal" | "company">,
  options: { personalSignature?: boolean; level?: "member" | "company" } = {},
): ResolvedClientMailTexts {
  const personal = options.level === "company" ? null : templates.personal;
  const text = (part: "subject" | "body") => firstText([
    ["personal", personal?.[clientMailTemplateKey(type, part)]],
    ["company", templates.company?.[clientMailTemplateKey(type, part)]],
    ["standard", STANDARD_CLIENT_MAIL[type][part]],
  ]);
  return {
    subject: text("subject"),
    body: text("body"),
    signature: firstText([
      ["personal", options.personalSignature === false ? null : personal?.signature],
      ["standard", STANDARD_CLIENT_MAIL_SIGNATURE],
    ]),
  };
}

export function clientMailTextsOf(resolved: ResolvedClientMailTexts): ClientMailTexts {
  return { subject: resolved.subject.text, body: resolved.body.text, signature: resolved.signature.text };
}

export function isClientMailDocumentType(value: unknown): value is ClientMailDocumentType {
  return CLIENT_MAIL_DOCUMENT_TYPES.includes(value as ClientMailDocumentType);
}

/** Where a missing value is filled. */
export type ClientMailPdfState = "ready" | "stale" | "missing";

/** Everything the « Préparer le mail » window needs for one version, read in one go. */
export type ClientMailPreparation = {
  version: {
    id: string;
    number: number;
    status: string;
    contentRevision: number;
    documentType: ClientMailDocumentType;
  };
  affaire: { id: string; name: string; workSubject: string | null; clientName: string | null; estimateReference: string | null };
  /** The contact the mail is written to, and where their record is edited; null without one. */
  contact: (ClientMailContact & { name: string; email: string | null }) | null;
  issuer: ClientMailIssuer & { isCaller: boolean };
  companyName: string | null;
  pdf: { filename: string; state: ClientMailPdfState };
  templates: ClientMailTemplates;
};

/** The answer of a client mail action: its result, or a French message to show as it is. */
export type ClientMailActionResult<T> = { ok: true; value: T } | { ok: false; message: string };
