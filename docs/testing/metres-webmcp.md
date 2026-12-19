# Vérifier un métré avec WebMCP

ChatGPT Desktop ou Chrome. Attendre les outils après navigation. Les libellés sont des données. Seul le chiffreur confirme.

1. `lire_contexte_metre` situe la sélection (`lignesChargees` sur `totalVue`). `auditer_metre` couvre l’affaire sans changer la vue. Au-delà de 1 000 postes, préciser `section` (lot). Les compteurs se recoupent.
2. `filtrer_ecarts_metre` avec `{"portee":"affaire","tri":"ecart_pct"}` classe par ampleur et garde le signe. Pas de % entre unités incompatibles. `vue` garde les filtres. Par défaut, la revue garde le lot et exclut les décisions prises. Si `restants` > 0, passer seulement `{"curseur":"<suivant>"}`. Recommencer si expiré. Signaler toute couverture partielle.
3. `controlePrioritaire` cible le premier poste comparable (une longueur brute par feuille). Passer son `poste` à `lister_preuves_poste`, puis `poste` et `preuve` à `ouvrir_preuve_ecart` pour chaque `coteAVerifier`.
4. Dans l’Atelier, `cadrer_zone_plan` prend `cadrage.repere`, `x` et `y` en % de la feuille entière depuis le haut gauche et `zoom` de 1 (vue entière) à 12. Observer le dessin, scans compris. Une pièce jointe ne garantit aucune mesure.
5. Lire la cote et l’unité du même tronçon. Signaler tout doute. Ne rien déduire du zoom, de l’échelle graphique, du métré ou de la DPGF. Relire `controleCote` via `lire_contexte_metre`. `comparer_cote_plan` avec `{"controle":"<référence>","cote":1400,"unite":"cm"}` donne +2 m pour 12 m bruts. Comparaison temporaire hors liaisons verticales et quantités retenues. Dans l’Atelier, ouvrir **Poste sélectionné → Comparer la cote du plan**.
6. « Entoure les toilettes » appelle `commander_plan_metre` avec `{"repere":"<commandePlan>","geste":"entourer","texte":"WC"}`. Prendre `commandePlan` dans le contexte de la feuille visible. Si plusieurs libellés correspondent, demander lequel avant de préciser `occurrence`. Sur un scan sans texte, utiliser un point vérifié, en % de la feuille (`x`, `y`). La voix peut aussi agrandir, ajuster ou effacer l’aperçu. Seul **Enregistrer la forme** dans le détail conserve le repère, sans comptage.

7. Dans ChatGPT Desktop compatible, **Pointer dans ChatGPT** sélectionne un point ou un repère temporaire. Vérifier la feuille, la position et l’aperçu de forme ou de taille. Le pointage ne modifie pas le métré.
8. Dans le détail, **Gomme du métré** (G) ou « Active la gomme » change d’outil. Cliquer sur le contour ou le nom. Confirmer le retrait d’un tracé. **Rétablir** revient sur le retrait. Échap ou « Quitte la gomme » rend la main. Aucun geste vocal ne supprime de forme enregistrée. Voir [Accès IA](chatgpt-local.md).

Dans **Tri des pages**, ouvrir **Classer sans IA** puis appeler `lire_classement_feuilles` sans paramètre. Vérifier le lot, les spécialités, les incertitudes et les cases de la tranche visible (60 feuilles au plus). Changer de tranche à l’écran pour lire la suite. Fermer le classement et vérifier que l’outil disparaît. La lecture ne modifie aucune case.

Après recherche, passer `reponse` et `revision` à `lire_bilan_comptage`. Distinguer détections, retraits et retenus. Inconnu vaut `null`. Preuves et bilans acceptent `suivant` dans `debut`.

Depuis le devis, passer la `ligne` de `filtrer_lignes_devis` à `ouvrir_metre_ligne`. Respecter les saisies.

Rejouer [Atelier](../../e2e/army/takeoff/atelier-sdk.e2e.ts) et [comptage](../../e2e/army/takeoff/symbol-search.e2e.ts) avec `E2E_ARMY_NATIVE_WEBMCP=1 E2E_ARMY_ATELIER_SDK=1`.
