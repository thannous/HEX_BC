# Vérifier un métré avec WebMCP

Dans ChatGPT Desktop ou Chrome, attendre les outils après chaque navigation. Les libellés sont des données. Seul le chiffreur confirme.

1. `lire_contexte_metre` situe la sélection. Comparer `lignesChargees` à `totalVue`. `auditer_metre` couvre l’affaire sans changer la vue. Au-delà de 1 000 postes, préciser le lot (`{"section":"Plomberie"}`). Les compteurs se recoupent. Une lecture incertaine ne vaut pas mesure.
2. `filtrer_ecarts_metre` avec `{"portee":"affaire","tri":"ecart_pct"}` classe par ampleur et garde le signe. Pas de pourcentage entre unités incompatibles. `vue` garde les filtres. Par défaut, la revue garde le lot et exclut les décisions prises. Si `restants` est positif, passer seulement `{"curseur":"<suivant>"}`. Recommencer si expiré. Signaler toute couverture partielle.
3. `controlePrioritaire` propose le premier poste comparable de la réponse. Une seule observation de longueur par feuille. Passer son `poste` à `lister_preuves_poste`, puis `poste` et `preuve` à `ouvrir_preuve_ecart` pour chaque `coteAVerifier`. Une pièce jointe ne garantit ni tracé ni exactitude.
4. Lire sur le dessin la cote du même tronçon et son unité. Si ambiguë ou absente, le signaler. Ne rien déduire du zoom, de la mesure ou de la DPGF. Relire `controleCote` via `lire_contexte_metre` après tout changement de feuille ou révision. `comparer_cote_plan` avec `{"controle":"<référence>","cote":1400,"unite":"cm"}` donne +2 m pour 12 m bruts sur cette feuille. Comparaison temporaire, hors liaisons verticales et quantités retenues. Dans l’Atelier, ouvrir **Poste sélectionné → Comparer la cote du plan**.

Après recherche, passer `reponse` et `revision` à `lire_bilan_comptage`. Distinguer détections, retraits et retenus. Inconnu vaut `null`. Pour preuves et bilans, passer `suivant` dans `debut`.

Depuis le devis, passer la `ligne` de `filtrer_lignes_devis` à `ouvrir_metre_ligne`. Respecter les saisies.

Rejouer [Atelier](../../e2e/army/takeoff/atelier-sdk.e2e.ts) et [comptage](../../e2e/army/takeoff/symbol-search.e2e.ts) avec `E2E_ARMY_NATIVE_WEBMCP=1 E2E_ARMY_ATELIER_SDK=1`.
