import { describe, expect, it } from "vitest";

import {
  planCommandRequestSchema, planOccurrenceWasGiven, planPointWasGiven, takeoffPlanCommandTool, takeoffReviewPrepareAction, takeoffReviewWorkflowSchema,
} from "./takeoff-review-contract";

// TI-745, review: a reason or a quantity the member did not say opens no dialog filled with it. Ways it could mislead:
// « 12,5 » read as 125, « 1 200,5 » as 1200, a reference « 5.2.1 » as 521, « pas un doublon » as a doublon, and those of
// the follow-up: a sign set apart, a bound of a range, a part of a date, an alternative, a denied number, a negation far
// before the reason.
const ITEM = "6b1d0000-0000-4000-8000-000000000001";
const quantity = (question: string, quantite: number) =>
  takeoffReviewPrepareAction({ geste: "saisir_quantite", quantite }, ITEM, question).prefill;
const reason = (question: string, motif: "doublon" | "erreur_lecture" | "hors_perimetre") =>
  takeoffReviewPrepareAction({ geste: "ecarter", motif }, ITEM, question).prefill;

describe("temporary plan gestures", () => {
  const shape = { geste: "entourer", texte: "WC" };

  it("keeps the sheet handle out of the model input and requires it to address the page", () => {
    const repere = crypto.randomUUID();
    expect(takeoffPlanCommandTool.input.safeParse({ ...shape, repere }).success).toBe(false);
    expect(planCommandRequestSchema.safeParse(shape).success).toBe(false);
    expect(planCommandRequestSchema.safeParse({ ...shape, repere: "page 1" }).success).toBe(false);
    expect(planCommandRequestSchema.parse({ ...shape, repere, occurrence: 2, taille: 30 })).toEqual({ ...shape, repere, occurrence: 2, taille: 30 });
    expect(planCommandRequestSchema.safeParse({ ...shape, repere, x: 20, y: 50 }).success).toBe(false);
  });

  it.each([
    { geste: "centrer", texte: "Toilettes" }, { geste: "centrer", x: 0, y: 100 },
    { geste: "losange", taille: 1 }, { geste: "encadrer" }, { geste: "effacer" },
    { geste: "agrandir" }, { geste: "reduire" }, { geste: "ajuster" }, { geste: "gomme" }, { geste: "quitter_gomme" },
  ])("accepts a bounded command %j", (args) => {
    expect(takeoffPlanCommandTool.input.safeParse(args).success).toBe(true);
  });

  it.each([
    { geste: "gomme", texte: "WC" }, { geste: "quitter_gomme", x: 1, y: 1 },
    { geste: "centrer" }, { geste: "effacer", texte: "WC" }, { geste: "ajuster", taille: 3 },
    { geste: "agrandir", x: 10, y: 50 }, { geste: "enregistrer" }, { ...shape, occurrence: 0 },
    { ...shape, occurrence: 1.5 }, { ...shape, occurrence: 1001 }, { geste: "losange", occurrence: 2 },
    { ...shape, taille: 31 }, { ...shape, taille: 0 }, { ...shape, texte: " " }, { ...shape, texte: "a".repeat(121) },
    { geste: "entourer", x: 10 }, { geste: "entourer", y: 50 }, { geste: "entourer", x: 120, y: -3 },
    { ...shape, x: 20, y: 50 },
  ])("rejects an invalid command %j", (args) => {
    expect(takeoffPlanCommandTool.input.safeParse(args).success).toBe(false);
  });

  it.each(["Le deuxième WC.", "Choisis le 2e.", "Le n° 2.", "Centre le second.", "La deuxième.", "Occurrence 2.", "Les 2e toilettes."])(
    "recognizes the explicit rank in %s", (text) => expect(planOccurrenceWasGiven(text, 2)).toBe(true),
  );
  it.each([
    "Entoure les WC.", "Le premier WC.", "Pas le deuxième.", "Le 1er ou le 2e.", "Entoure les WC au niveau 2.",
    "Entoure les toilettes du deuxième étage.", "Entoure le WC sur la 2e feuille.",
    "Sur le plan au niveau n° 2.", "Les toilettes de la ligne 2.",
  ])(
    "refuses an inferred or ambiguous rank in %s", (text) => expect(planOccurrenceWasGiven(text, 2)).toBe(false),
  );

  it.each([
    ["Place un losange à X 20 %, Y 60 %.", 20, 60],
    ["Entoure à Y = 40,5 et X à 5.", 5, 40.5],
    ["Encadre à 10 pour cent et 28,5 %.", 10, 28.5],
    ["Centre à 20 % du haut et 60 % de la gauche.", 60, 20],
    ["Cadre à X 20 % de la gauche et Y 60 % du haut.", 20, 60],
  ] as const)("accepts coordinates given by the user in %s", (text, x, y) => {
    expect(planPointWasGiven(text, x, y)).toBe(true);
  });

  it.each([
    "Entoure les toilettes.", "Entoure les WC 20 et 60.", "Centre X 20.", "Ne vise pas X 20 Y 60.",
    "Entoure à 20 % ou 60 %.", "La façade X 20 m et le mur Y 60 m.", "Centre X 20 000 Y 60 000.",
    "Centre à 20 % du haut et 60 % de la gauche.", "Place un repère à X 20 ou Y 60.",
    "Cadre X 20 % du haut et Y 60 % de la gauche.", "À 20 % de la droite et 60 % du bas.",
    "Entoure à X 60 et Y 20.", "Entoure à X 20,5 et Y 60.", "Encadre à 20 %, 60 % ou 80 %.",
  ])("refuses an inferred or ambiguous point in %s", (text) => {
    expect(planPointWasGiven(text, 20, 60)).toBe(false);
  });
});

describe("the values a spoken or written request starts a confirmation with", () => {
  it.each([
    ["Saisis 1200.", 1200],
    ["Saisis 1 200 mètres.", 1200],
    ["Saisis 1 200.", 1200],
    ["Saisis 12 pour ce poste.", 12],
    ["saisis 1 200", 1200],
    ["Saisis 120 m2", 120],
    ["Saisis 35 m3", 35],
    ["saisis 1 200 m2", 1200],
    ["Je n’ai pas fini. Saisis 40.", 40],
    ["Saisis 120 M2", 120],
    ["Saisis 120 M²", 120],
    ["Saisis 120 DM2", 120],
    // Review 2: a negation only reaches the number of its clause.
    ["Non, saisis 40", 40],
    ["Non, mets 45", 45],
    ["non c’est 40", 40],
    ["Le mesuré n’est pas bon : saisis 45", 45],
    ["Je n’ai pas compté le palier : saisis 45", 45],
    ["N’hésite pas, saisis 40", 40],
    ["Ne touche à rien d’autre, saisis 45", 45],
    // A limit: the clause « Ne saisis pas » ends before « 40 ».
    ["Ne saisis pas, attends : 40", 40],
    // Review 2: « le N » is a rank only before what is said of it.
    ["Prends le 45", 45],
    ["garde le 40", 40],
    ["Le 45", 45],
    ["La 45", 45],
  ])("prefills a whole quantity said without ambiguity: « %s »", (question, said) => {
    expect(quantity(question, said)).toEqual({ quantity: said });
  });

  it.each([
    ["Saisis 12.5.", 125],
    ["Saisis 12,5.", 125],
    ["Saisis 12,5.", 12],
    ["Saisis 1 200,5.", 1200],
    ["Saisis 1 200,5.", 1],
    ["La référence 5.2.1, saisis la quantité.", 521],
    ["La référence 5.2.1, saisis la quantité.", 1],
    ["Saisis -5.", 5],
    ["Saisis \u22125.", 5],
    ["saisis -1 200", 200],
    ["saisis -1 200", 1200],
    ["saisis - 1 200", 1200],
    ["saisis \u2212 1 200", 1200],
    ["entre 12 et 15", 12],
    ["entre 12 et 15", 15],
    ["12 à 15", 12],
    ["12 à 15", 15],
    ["12-15", 12],
    ["12-15", 15],
    ["12 – 15", 15],
    ["le 12/03", 12],
    ["le 12/03", 3],
    ["40 ou 50", 40],
    ["40 ou 50", 50],
    ["pas 40, attends", 40],
    ["Saisis 12 sur la 3e ligne.", 12],
    ["Saisis 12 pour le poste 4.", 12],
    ["saisis moins 5", 5],
    ["Pour le poste 4, saisis quatre", 4],
    ["article 4 : saisis quatre", 4],
    ["lot 8", 8],
    ["page 8", 8],
    ["poste #8", 8],
    ["réf. 12", 12],
    ["saisis \uff0d5", 5],
    ["ne saisis pas 40", 40],
    ["je ne veux pas les 40", 40],
    ["la 8ième ligne, c’est huit", 8],
    ["la 2, c’est six", 2],
    ["- 5", 5],
    ["\u2013 5", 5],
    ["- 1 200", 1200],
    ["Pour ce poste :\n- 5", 5],
  ])("prefills nothing from a number that is not the only one said, plain and whole: « %s » is not %d", (question, proposed) => {
    expect(quantity(question, proposed)).toEqual({});
  });

  it.each([
    ["Ce n’est pas un doublon, écarte-le.", "doublon"],
    ["Écarte-le, ce n’est pas une erreur de lecture.", "erreur_lecture"],
    ["Pas de doublon ici.", "doublon"],
    ["ce n’est pas du tout un doublon", "doublon"],
    ["je ne pense pas que ce soit un doublon", "doublon"],
    ["Ce n’est pas une erreur de lecture : c’est un doublon.", "doublon"],
    ["C’est un doublon ? Non.", "doublon"],
    ["Un doublon ? Non, une erreur de lecture.", "doublon"],
    ["doublon, je ne crois pas", "doublon"],
    ["c’est un doublon ou une erreur de lecture", "doublon"],
    ["C’est un doublon, pas une erreur de lecture.", "doublon"],
    ["doublon du poste 4, n’hésite pas", "doublon"],
    ["C’est hors lot, sans aucun doute", "hors_perimetre"],
  ] as const)("chooses no reason denied in its sentence, before or after it, in the answer to its question, or said beside another: « %s »", (question, motif) => {
    expect(reason(question, motif)).toEqual({});
  });

  it.each([
    ["c’est un doublon", "doublon", "duplicate"],
    ["Écarte-le, hors périmètre.", "hors_perimetre", "out_of_scope"],
    ["Je n’ai pas encore vu celui-ci. C’est un doublon.", "doublon", "duplicate"],
    ["Je n’ai pas encore vu celui-ci.\nC’est un doublon", "doublon", "duplicate"],
    // Review 2: a negation in the next sentence does not reach it, unless the reason is asked.
    ["C’est un doublon. Ne touche pas aux autres postes.", "doublon", "duplicate"],
    ["Doublon. N’hésite pas à passer au suivant.", "doublon", "duplicate"],
    ["Écarte-le, c’est hors lot. Pas de quantité.", "hors_perimetre", "out_of_scope"],
  ] as const)("chooses the reason the member said: « %s »", (question, motif, said) => {
    expect(reason(question, motif)).toEqual({ reason: said });
  });

  it("prefills what WebMCP passes, with no question to compare", () => {
    expect(takeoffReviewPrepareAction({ geste: "saisir_quantite", quantite: 40 }, ITEM).prefill).toEqual({ quantity: 40 });
    expect(takeoffReviewPrepareAction({ geste: "ecarter", motif: "doublon" }, ITEM).prefill).toEqual({ reason: "duplicate" });
  });

  // TI-782: the mark of a quantity a browser agent gave belongs to the page's WebMCP tools. The assistant's workflow, whose
  // quantity the member said, cannot carry it to the page.
  it("refuses a workflow that marks its quantity as an agent's", () => {
    const workflow = (prefill: object) => takeoffReviewWorkflowSchema.safeParse({ kind: "takeoff", projectId: ITEM,
      action: { type: "prepare", gesture: "enter_quantity", itemId: ITEM, prefill } }).success;
    expect(workflow({ quantity: 40 })).toBe(true);
    expect(workflow({ quantity: 40, fromAgent: true })).toBe(false);
  });
});
