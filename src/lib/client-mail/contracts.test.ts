import { describe, expect, it } from "vitest";

import {
  clientMailCompanyInputSchema,
  clientMailPersonalInputSchema,
  clientMailPreparationInputSchema,
  clientMailTextsOf,
  isEmptyClientMailRecord,
  resolveClientMailTexts,
} from "./contracts";
import { clientMailFixes } from "./fixes";
import { STANDARD_CLIENT_MAIL, STANDARD_CLIENT_MAIL_SIGNATURE } from "./template";

const NONE = { preliminary_subject: null, preliminary_body: null, quote_subject: null, quote_body: null };

describe("resolveClientMailTexts", () => {
  const company = { ...NONE, quote_subject: "Société {affaire}", quote_body: "Corps société\n\n{signature}", preliminary_subject: "Estimation société" };
  const personal = { ...NONE, quote_subject: "Perso {affaire}", preliminary_body: "Corps perso", signature: "Camille" };

  it("takes each text from the member, else the company, else the standard, type by type", () => {
    expect(resolveClientMailTexts("quote", { personal, company })).toEqual({
      subject: { text: "Perso {affaire}", source: "personal" },
      body: { text: "Corps société\n\n{signature}", source: "company" },
      signature: { text: "Camille", source: "personal" },
    });
    expect(resolveClientMailTexts("preliminary", { personal, company })).toEqual({
      subject: { text: "Estimation société", source: "company" },
      body: { text: "Corps perso", source: "personal" },
      signature: { text: "Camille", source: "personal" },
    });
    expect(clientMailTextsOf(resolveClientMailTexts("quote", { personal: null, company: null })))
      .toEqual({ ...STANDARD_CLIENT_MAIL.quote, signature: STANDARD_CLIENT_MAIL_SIGNATURE });
  });

  it("never lets one type's text write the other's", () => {
    const quoteOnly = { personal: { ...NONE, quote_subject: "Devis perso", quote_body: "Corps devis perso", signature: null }, company: null };
    expect(clientMailTextsOf(resolveClientMailTexts("preliminary", quoteOnly)))
      .toEqual({ ...STANDARD_CLIENT_MAIL.preliminary, signature: STANDARD_CLIENT_MAIL_SIGNATURE });
  });

  it("leaves the member's level aside for the company's editor, and their signature for someone else's document", () => {
    expect(resolveClientMailTexts("quote", { personal, company }, { level: "company" })).toEqual({
      subject: { text: "Société {affaire}", source: "company" },
      body: { text: "Corps société\n\n{signature}", source: "company" },
      signature: { text: STANDARD_CLIENT_MAIL_SIGNATURE, source: "standard" },
    });
    const other = resolveClientMailTexts("quote", { personal, company }, { personalSignature: false });
    expect(other.subject.source).toBe("personal");
    expect(other.signature).toEqual({ text: STANDARD_CLIENT_MAIL_SIGNATURE, source: "standard" });
  });

  it("reads a blank text as absent", () => {
    expect(resolveClientMailTexts("quote", { personal: { ...NONE, quote_subject: "  ", signature: "\n" }, company }).subject)
      .toEqual({ text: "Société {affaire}", source: "company" });
  });
});

describe("client mail inputs", () => {
  it("folds Windows line ends and keeps null for a text that follows the level above", () => {
    expect(clientMailPersonalInputSchema.parse({ ...NONE, quote_body: "Bonjour,\r\n\r\nSuite\r{signature}", signature: null }))
      .toEqual({ ...NONE, quote_body: "Bonjour,\n\nSuite\n{signature}", signature: null });
  });

  it("refuses in words a blank text, an unknown field, a subject on two lines, and a key it does not know", () => {
    const messages = (input: unknown) => clientMailCompanyInputSchema.safeParse(input).error?.issues.map((issue) => issue.message) ?? [];
    expect(messages({ ...NONE, quote_subject: " " })).toEqual(["L’objet ne peut pas être vide."]);
    expect(messages({ ...NONE, quote_body: "{marge}" })).toEqual([
      "Le corps du message contient un champ inconnu : {marge}. Choisissez un champ de la liste ou retirez les accolades.",
    ]);
    expect(messages({ ...NONE, preliminary_subject: "a\nb" })).toEqual(["L’objet tient sur une seule ligne."]);
    expect(clientMailCompanyInputSchema.safeParse({ ...NONE, signature: "x" }).success).toBe(false);
    expect(clientMailPersonalInputSchema.safeParse({ ...NONE, signature: "x", tenant_id: "t" }).success).toBe(false);
    expect(clientMailPersonalInputSchema.safeParse({ ...NONE, signature: "{signature}" }).success).toBe(false);
    expect(clientMailPreparationInputSchema.safeParse({ versionId: "1" }).success).toBe(false);
  });

  it("knows a record that writes nothing", () => {
    expect(isEmptyClientMailRecord({ ...NONE, signature: null })).toBe(true);
    expect(isEmptyClientMailRecord({ ...NONE, signature: "x" })).toBe(false);
  });
});

describe("clientMailFixes", () => {
  const base = {
    version: { id: "v", number: 1, status: "draft", contentRevision: 1, documentType: "quote" as const },
    affaire: { id: "a1", name: "Affaire", workSubject: null, clientName: null, estimateReference: null },
    contact: { civility: null, firstName: null, lastName: "Martin", name: "Martin", email: null },
    issuer: { name: "Camille", role: null, phone: null, email: null, isCaller: true },
    templates: { can_edit_company: false },
  };
  const all = ["civilité", "nom du contact", "prénom du contact", "client", "objet des travaux", "numéro de devis",
    "émetteur", "fonction émetteur", "téléphone émetteur", "e-mail émetteur", "entreprise"] as const;

  it("names each missing value and where the member fills it", () => {
    expect(clientMailFixes(all, base).map((fix) => `${fix.label} → ${fix.href}`)).toEqual([
      "Civilité de l’interlocuteur → /dashboard/affaires/a1",
      "Nom de l’interlocuteur → /dashboard/affaires/a1",
      "Prénom de l’interlocuteur → /dashboard/affaires/a1",
      "Client → /dashboard/affaires/a1",
      "Lot de l’affaire → /dashboard/affaires/a1",
      "Numéro de devis → null",
      "Votre nom → /dashboard/profile",
      "Votre fonction → /dashboard/profile",
      "Votre téléphone → /dashboard/profile",
      "Votre e-mail professionnel → /dashboard/profile",
      "Nom de l’entreprise → null",
    ]);
  });

  it("links an admin to the company's settings, and says « Interlocuteur » once when there is none", () => {
    const fixes = clientMailFixes(all, { ...base, contact: null, templates: { can_edit_company: true } });
    expect(fixes.filter((fix) => fix.label === "Interlocuteur")).toEqual([{ field: "civilité", label: "Interlocuteur", href: "/dashboard/affaires/a1" }]);
    expect(fixes.find((fix) => fix.field === "numéro de devis")?.href).toBe("/dashboard/admin/nomenclature");
    expect(fixes.find((fix) => fix.field === "entreprise")?.href).toBe("/dashboard/orders/templates?identite=1#identite");
  });

  it("offers no link for what an issued version froze, nor to someone else's profile", () => {
    const issued = clientMailFixes(all, { ...base, version: { ...base.version, status: "sent" }, issuer: { ...base.issuer, isCaller: false },
      templates: { can_edit_company: true } });
    expect(issued.filter((fix) => fix.href !== null).map((fix) => fix.label)).toEqual(["Civilité de l’interlocuteur", "Lot de l’affaire"]);
    expect(issued.map((fix) => fix.label)).toContain("Téléphone de l’émetteur");
    expect(clientMailFixes(["téléphone émetteur"], { ...base, issuer: { ...base.issuer, isCaller: false } }))
      .toEqual([{ field: "téléphone émetteur", label: "Téléphone de l’émetteur", href: null }]);
  });
});
