import { describe, expect, it } from "vitest";

import {
  CLIENT_MAIL_DOCUMENT_TYPES,
  CLIENT_MAIL_FIELDS,
  CLIENT_MAIL_MAX,
  SAMPLE_CLIENT_MAIL_FACTS,
  STANDARD_CLIENT_MAIL,
  STANDARD_CLIENT_MAIL_SIGNATURE,
  clientMailFieldsOf,
  clientMailTextRefusals,
  renderClientMail,
  type ClientMailFacts,
  type ClientMailTexts,
} from "./template";

const standard = (type: ClientMailFacts["documentType"]): ClientMailTexts => ({
  ...STANDARD_CLIENT_MAIL[type], signature: STANDARD_CLIENT_MAIL_SIGNATURE,
});
const facts = (overrides: Partial<ClientMailFacts> = {}): ClientMailFacts => ({
  ...SAMPLE_CLIENT_MAIL_FACTS, documentType: "quote", ...overrides,
});

describe("standard client mail", () => {
  it("writes a firm quote with its number, its works and the issuer's signature", () => {
    const mail = renderClientMail(standard("quote"), facts());
    expect(mail.subject).toBe("Centre technique des Rives – Devis ABC-DEV-2612-123 – Réseau incendie");
    expect(mail.body).toBe([
      "Bonjour Madame Martin,",
      "Vous trouverez ci-joint notre devis ABC-DEV-2612-123 pour l’affaire Centre technique des Rives – Réseau incendie.",
      "Je reste à votre disposition pour toute question ou précision sur cette proposition.",
      "Bien cordialement,",
      "Camille Durand\nChargée d’affaires\n01 23 45 67 89",
    ].join("\n\n"));
    expect(mail.missing).toEqual([]);
  });

  it("keeps a préchiffrage indicative and asks for no signature of the client", () => {
    const mail = renderClientMail(standard("preliminary"), facts({ documentType: "preliminary" }));
    expect(mail.subject).toBe("Centre technique des Rives – Préchiffrage ABC-DEV-2612-123 – Réseau incendie");
    expect(mail.body).toContain("notre préchiffrage ABC-DEV-2612-123");
    expect(mail.body).toContain("Cette estimation est indicative et ne nous engage pas.");
    expect(mail.body).not.toMatch(/sign|bon pour accord|retourn/i);
    expect(renderClientMail(standard("quote"), facts()).body).not.toMatch(/indicati/i);
  });

  it("greets with « Bonjour, » without a reliable civility, and drops what is unknown without leaving a hole", () => {
    const mail = renderClientMail(standard("quote"), facts({
      contact: { civility: null, firstName: "Jeanne", lastName: "Martin" },
      estimateReference: null, workSubject: null,
      issuer: { name: "Camille Durand", role: null, phone: null, email: null },
    }));
    expect(mail.subject).toBe("Centre technique des Rives – Devis");
    expect(mail.body).toBe([
      "Bonjour,",
      "Vous trouverez ci-joint notre devis pour l’affaire Centre technique des Rives.",
      "Je reste à votre disposition pour toute question ou précision sur cette proposition.",
      "Bien cordialement,",
      "Camille Durand",
    ].join("\n\n"));
    expect(mail.missing).toEqual(["civilité", "objet des travaux", "numéro de devis", "fonction émetteur", "téléphone émetteur"]);
  });

  it("greets with « Bonjour, » without any contact and names the contact fields as missing", () => {
    const mail = renderClientMail(standard("quote"), facts({ contact: null }));
    expect(mail.body.startsWith("Bonjour,\n\n")).toBe(true);
    expect(mail.missing).toEqual(["civilité", "nom du contact"]);
  });

  it("leaves no tag, brace or bracket in any standard text, whatever is missing", () => {
    for (const documentType of CLIENT_MAIL_DOCUMENT_TYPES) {
      for (const sparse of [facts({ documentType }), facts({
        documentType, contact: null, clientName: null, workSubject: null, estimateReference: null, companyName: null,
        issuer: { name: "", role: null, phone: null, email: null },
      })]) {
        const mail = renderClientMail(standard(documentType), sparse);
        expect(`${mail.subject}\n${mail.body}`).not.toMatch(/[{}[\]]/);
        expect(mail.body).not.toMatch(/\n{3,}/);
        expect(mail.subject).not.toMatch(/\n/);
      }
    }
  });
});

describe("renderClientMail", () => {
  it("reads every field whatever its case or accents", () => {
    const mail = renderClientMail({
      subject: "{AFFAIRE} / {Numero de devis} / {version} / {type de document}",
      body: "{civilite} {prénom du contact} {nom du contact} — {client} — {entreprise}\n{émetteur}, {fonction emetteur}, {téléphone émetteur}, {e-mail émetteur}",
      signature: "x",
    }, facts());
    expect(mail.subject).toBe("Centre technique des Rives / ABC-DEV-2612-123 / V1 / Devis");
    expect(mail.body).toBe("Madame Jeanne Martin — Régie des Rives — Tuyauterie des Rives\n"
      + "Camille Durand, Chargée d’affaires, 01 23 45 67 89, camille.durand@exemple.fr");
  });

  it("keeps a subject on one line even when a value holds a line break", () => {
    expect(renderClientMail({ subject: "{affaire} – {objet des travaux}", body: "x", signature: "x" },
      facts({ affaireName: "Centre\ntechnique", workSubject: " Réseau \n incendie " })).subject)
      .toBe("Centre technique – Réseau incendie");
  });

  it("keeps the paragraphs and the accents of a body as they were typed", () => {
    const body = "Bonjour,\n\nPremière ligne : été, façade, œuvre.\nDeuxième ligne.\n\n\tRetrait conservé\n\nÀ bientôt";
    expect(renderClientMail({ subject: "x", body, signature: "x" }, facts()).body).toBe(body);
  });

  it("writes the member's signature where {signature} stands, with its own fields", () => {
    const mail = renderClientMail({
      subject: "x", body: "Bonjour,\n\n{signature}\n\nPS : à bientôt.",
      signature: "{émetteur}\n{entreprise}\n{e-mail émetteur}",
    }, facts());
    expect(mail.body).toBe("Bonjour,\n\nCamille Durand\nTuyauterie des Rives\ncamille.durand@exemple.fr\n\nPS : à bientôt.");
  });

  it("does not write twice the line just above {signature}, and always writes the rest of the signature", () => {
    // A name typed before {signature}: not signed twice, the role and the phone still written.
    expect(renderClientMail({
      subject: "x", body: "Bonjour,\n\nCordialement,\nCAMILLE DURAND\n{signature}", signature: STANDARD_CLIENT_MAIL_SIGNATURE,
    }, facts()).body).toBe("Bonjour,\n\nCordialement,\nCAMILLE DURAND\nChargée d’affaires\n01 23 45 67 89");

    // A signature that opens with the standard body's own closing: the name and the phone are not lost.
    expect(renderClientMail({ ...standard("quote"), signature: "Bien cordialement,\nCamille Durand\n06 00 00 00 00" }, facts()).body)
      .toMatch(/proposition\.\n\nBien cordialement,\n\nCamille Durand\n06 00 00 00 00$/);

    // The same words further up in the body are not the line above: the whole signature is written.
    expect(renderClientMail({
      subject: "x", body: "{entreprise}\n\nBonjour,\n\n{signature}", signature: "{entreprise}\n{téléphone émetteur}",
    }, facts()).body).toBe("Tuyauterie des Rives\n\nBonjour,\n\nTuyauterie des Rives\n01 23 45 67 89");

    // A signature reduced to the line above writes nothing more, and leaves no hole.
    expect(renderClientMail({ subject: "x", body: "Bonjour,\n\nCamille Durand\n{signature}\n\nPS", signature: "{émetteur}" }, facts()).body)
      .toBe("Bonjour,\n\nCamille Durand\n\nPS");
  });

  it("writes every line of the signature under the indentation of {signature}", () => {
    expect(renderClientMail({ subject: "x", body: "Bonjour,\n\n  {signature}", signature: "{émetteur}\n{entreprise}" }, facts()).body)
      .toBe("Bonjour,\n\n  Camille Durand\n  Tuyauterie des Rives");
  });

  it("greets through {salutation} in a text of one's own: by name with a civility, by « Bonjour » alone without", () => {
    const texts = { subject: "x", body: "{salutation},\n\nVoici notre offre.", signature: "x" };
    expect(renderClientMail(texts, facts()).body).toBe("Bonjour Madame Martin,\n\nVoici notre offre.");
    for (const contact of [null, { civility: null, firstName: "Jeanne", lastName: "Martin" }, { civility: "monsieur" as const, firstName: null, lastName: " " }]) {
      const mail = renderClientMail(texts, facts({ contact }));
      expect(mail.body).toBe("Bonjour,\n\nVoici notre offre.");
      expect(mail.missing.length).toBeGreaterThan(0);
    }
    expect(renderClientMail(texts, facts({ contact: { civility: null, firstName: "Jeanne", lastName: "Martin" } })).missing).toEqual(["civilité"]);
  });

  it("writes no signature a body does not ask for, and does not ask for its fields", () => {
    const mail = renderClientMail({ subject: "x", body: "Bonjour,\n\nÀ bientôt.", signature: "{fonction émetteur}" },
      facts({ issuer: { name: "Camille Durand", role: null, phone: null, email: null } }));
    expect(mail.body).toBe("Bonjour,\n\nÀ bientôt.");
    expect(mail.missing).toEqual([]);
  });

  it("names the missing fields once, in the list's order, the signature's included", () => {
    const mail = renderClientMail({
      subject: "{numéro de devis} {client}", body: "{client} {numéro de devis} {civilité}\n\n{signature}", signature: "{téléphone émetteur}",
    }, facts({ clientName: " ", estimateReference: null, contact: null, issuer: { name: "Camille Durand", role: null, phone: null, email: null } }));
    expect(mail.missing).toEqual(["civilité", "client", "numéro de devis", "téléphone émetteur"]);
  });

  it("writes a value that looks like a field or an optional part as it is", () => {
    const mail = renderClientMail({ subject: "{affaire}", body: "Affaire {affaire}[ – {objet des travaux}]", signature: "x" },
      facts({ affaireName: "Lot {client} [A]", workSubject: "{signature}" }));
    expect(mail.subject).toBe("Lot {client} [A]");
    expect(mail.body).toBe("Affaire Lot {client} [A] – {signature}");
  });
});

describe("clientMailTextRefusals", () => {
  it("accepts the standard texts and each field in its part", () => {
    for (const type of CLIENT_MAIL_DOCUMENT_TYPES) {
      expect(clientMailTextRefusals("subject", STANDARD_CLIENT_MAIL[type].subject)).toEqual([]);
      expect(clientMailTextRefusals("body", STANDARD_CLIENT_MAIL[type].body)).toEqual([]);
    }
    expect(clientMailTextRefusals("signature", STANDARD_CLIENT_MAIL_SIGNATURE)).toEqual([]);
    expect(clientMailFieldsOf("body")).toEqual(CLIENT_MAIL_FIELDS);
    expect(clientMailFieldsOf("subject")).not.toContain("signature");
    expect(clientMailFieldsOf("signature")).not.toContain("signature");
  });

  it("refuses a blank text, a text over its bound and a subject on two lines", () => {
    expect(clientMailTextRefusals("body", " \n\t")).toEqual(["Le corps du message ne peut pas être vide."]);
    expect(clientMailTextRefusals("subject", "s".repeat(CLIENT_MAIL_MAX.subject))).toEqual([]);
    expect(clientMailTextRefusals("subject", "s".repeat(CLIENT_MAIL_MAX.subject + 1))).toEqual(["L’objet : 200 caractères au plus."]);
    expect(clientMailTextRefusals("body", "b".repeat(CLIENT_MAIL_MAX.body + 1))).toEqual(["Le corps du message : 4000 caractères au plus."]);
    expect(clientMailTextRefusals("signature", "g".repeat(CLIENT_MAIL_MAX.signature + 1))).toEqual(["La signature : 600 caractères au plus."]);
    expect(clientMailTextRefusals("subject", "Devis\nsuite")).toEqual(["L’objet tient sur une seule ligne."]);
  });

  it("refuses a field that is not in the list, so that no tag reaches a message", () => {
    expect(clientMailTextRefusals("body", "Bonjour {prenom}, marge {marge} et {prix de revient}")).toEqual([
      "Le corps du message contient des champs inconnus : {prenom}, {marge}, {prix de revient}. Choisissez un champ de la liste ou retirez les accolades.",
    ]);
    expect(clientMailTextRefusals("subject", "{affaire} {id}")).toEqual([
      "L’objet contient un champ inconnu : {id}. Choisissez un champ de la liste ou retirez les accolades.",
    ]);
  });

  it("refuses a brace left open and a bracket without its pair, which would be written as typed", () => {
    const brace = "Le corps du message contient une accolade isolée : un champ s’écrit en entier, comme {affaire}.";
    const bracket = "Le corps du message contient un crochet sans son pendant : un passage facultatif s’écrit [ … ], sans crochets à l’intérieur.";
    expect(clientMailTextRefusals("body", "Affaire {affaire\nsuite")).toEqual([brace]);
    expect(clientMailTextRefusals("body", "Affaire affaire}")).toEqual([brace]);
    expect(clientMailTextRefusals("body", "Affaire {affaire} [réf. {numéro de devis}")).toEqual([bracket]);
    expect(clientMailTextRefusals("body", "Devis[ ([{numéro de devis}])]")).toEqual([bracket]);
    // Brackets that hold no field stay plain text, on a line with or without a field.
    expect(clientMailTextRefusals("subject", "[URGENT] {affaire}[ – {objet des travaux}]")).toEqual([]);
    expect(clientMailTextRefusals("body", "Voir l’annexe [A\n{affaire}")).toEqual([]);
  });

  it("refuses {signature} outside the body", () => {
    expect(clientMailTextRefusals("subject", "{affaire} {signature}")).toEqual(["{signature} ne s’écrit que dans le corps du message."]);
    expect(clientMailTextRefusals("signature", "{émetteur}\n{Signature}")).toEqual(["{signature} ne s’écrit que dans le corps du message."]);
  });
});
