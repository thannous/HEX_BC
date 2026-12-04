# Audit produit du 2026-07-23 — inventaire versionné

Le [registre historique complet](AUDIT-2026-07-source.normalized.json) conserve les constats et leurs rapprochements.

## Arbitrages

- Dans la cellule Prix unitaire, « 2.500 » groupe les milliers car la saisie d'un montant en euros est limitée à deux décimales.
- Évaluer les écarts au centime entre le total de ligne et le prix unitaire affiché multiplié par la quantité en tenant compte de leurs arrondis distincts.
- Distinguer la validité du devis de l'échéance du lien dans les libellés du portail.
- Traiter les accents écran par écran. Dans une fixture de collage, les intitulés de colonnes font partie des données d'entrée du scénario.
- Rouvrir un constat avant de conclure qu'il reste à traiter. Motiver chaque constat laissé ouvert.

## Contrôles à compléter

- Le pied du tableau du devis doit inclure les lignes tarifées à la racine.
- L'assistant et la création directe doivent respecter l'héritage de la TVA et de la devise d'une affaire existante.
- La création par modèle doit respecter les paramètres de prix saisis par le chiffreur.
- Inverser le tri depuis la file d'approbation doit actualiser les résultats et le sens indiqué par la commande.
- La page d'un lien de devis expiré doit afficher les coordonnées de l'émetteur lorsque le lien permet d'y accéder.
- Les libellés français affichés à l'écran doivent conserver leurs accents.
- Le chiffreur doit pouvoir identifier les montants de ligne écrêtés.
