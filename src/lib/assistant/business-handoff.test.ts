import { describe, expect, it } from "vitest";

import { businessCommandSchema, businessScopeSchema } from "./business-command";
import { prepareBusinessHandoff, requestedBusinessAction } from "./business-handoff";

describe("actions métier depuis le chat", () => {
  it.each([
    ["Ouvre l’affaire « Lot A »", "ouvrir_affaire"],
    ["Ouvre l’affaire « Plans du Marché »", "ouvrir_affaire"],
    ["Ouvre les plans de l’affaire « Devis V2 »", "ouvrir_plans"],
    ["Emmène-moi sur les plans du projet Argon", "ouvrir_plans"],
    ["Va dans les prix de cette affaire", "ouvrir_prix"],
    ["Afficher les métrés de l’affaire « Relais »", "ouvrir_metre"],
    ["Ouvre le devis de cette affaire", "ouvrir_devis"],
    ["Montre les écarts du lot Plomberie", "verifier_ecarts"],
    ["Montre-moi les écarts du métré supérieurs à 1 % du lot Plomberie dans l’affaire « Marché ».", "verifier_ecarts"],
    ["Vérifie les écarts à la DPGF de plus de 1,0 %.", "verifier_ecarts"],
    ["Ouvre le menu des actions de la ligne Robinet DN 20", "menu_ligne"],
    ["Donne le total du devis V3 de l’affaire Orion", "lire_total_devis"],
    ["Prépare l’offre applicable la moins chère pour les deux vannes sphère DN 50.", "simuler_prix"],
    ["Propose la quantité de la DPGF pour ce poste.", "proposer_dpgf"],
    ["Prépare l’acceptation du mesuré pour cette ligne.", "preparer_mesure"],
  ])("%s", (text, action) => expect(requestedBusinessAction(text)).toBe(action));

  it.each([
    "Comment ouvrir ce devis de l’affaire Alpha ?", "Je ne veux pas ouvrir le projet Alpha.",
    "N’ouvre pas le projet Alpha.", "Ne prépare pas l’acceptation du mesuré.",
    "Prépare l’offre la moins chère à 38 €.", "Simule le meilleur prix avec remise.",
    "Retiens l’offre la moins chère.", "Prépare le meilleur prix et applique immédiatement.",
    "Prépare une saisie DPGF et écarte les mesures.", "Explique la quantité de la DPGF.",
    "Montre les écarts supérieurs à 5 % du lot Plomberie.", "Ouvre les pièces de l’affaire Delta.",
    "Montre les écarts du métré inférieurs à 1 %.", "Ne vérifie pas les écarts du métré.",
    "Montre les écarts à la DPGF de plus de 1 % avec 5 % de marge.",
    "Lance la tournée de chiffrage sur ce devis.", "Lis le CCTP.",
  ])("laisse les demandes hors périmètre au parcours habituel · %s", text => {
    expect(prepareBusinessHandoff(text)).toBeNull();
  });

  it("recopie les seuls critères explicités et garde le filtre métier des écarts", async () => {
    const handoff = prepareBusinessHandoff(
      "Vérifie les écarts supérieurs à 1 % du lot Plomberie. Prépare l’acceptation du mesuré pour la conduite DN 50.",
    )!;
    const parsed = { action: "preparer_mesure", lot: "Plomberie", libelle: "Conduite DN50" };
    await handoff.tools[0].run(parsed, new AbortController().signal);
    expect(handoff.command()).toEqual({ ...parsed, ecartAVerifier: true });
  });

  it.each([
    { affaire: "Autre" }, { affaire: "Alpha" }, { affaire: null }, { libelle: "vanne DN 5" }, { libelle: null },
    { version: null }, { version: 3 }, { lot: "Lot fantôme" }, { lot: null }, { action: "ouvrir_affaire" },
  ])("refuse les critères inventés, tronqués ou oubliés · %j", async fields => {
    const handoff = prepareBusinessHandoff(
      "Sur le devis V2 de l’affaire « Alpha 3 », lot Plomberie, simule la meilleure offre pour la vanne DN50.",
    )!;
    await expect(handoff.tools[0].run({ action: "simuler_prix", libelle: "Vanne DN50",
      affaire: "Alpha 3", lot: "Plomberie", version: 2, ...fields }, new AbortController().signal)).rejects.toThrow();
    expect(handoff.command()).toBeUndefined();
  });

  it("ne reçoit ni destination arbitraire, prix, sélecteur, instruction SQL, identifiant ni autre membre", () => {
    for (const key of ["url", "prix", "sql", "selector", "userId", "tenantId", "itemId", "versionId", "projectId"]) {
      expect(businessCommandSchema.safeParse({ action: "simuler_prix", [key]: "x" }).success).toBe(false);
    }
    expect(businessScopeSchema.safeParse({ userId: crypto.randomUUID() }).success).toBe(false);
    expect(businessCommandSchema.safeParse({ action: "appliquer" }).success).toBe(false);
  });
});
