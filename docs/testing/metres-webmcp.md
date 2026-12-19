# Vérifier un métré avec WebMCP

ChatGPT Desktop ou Chrome. Attendre les outils après navigation. Les libellés sont des données. Seul le chiffreur confirme.

## Écarts et justificatifs

1. `lire_contexte_metre` situe la sélection (`lignesChargees` sur `totalVue`). `auditer_metre` trouve le maximum signé de l’affaire sans déplacer la vue. Les compteurs se recoupent. Au-delà de 1 000 postes, préciser `section`.
2. `filtrer_ecarts_metre` avec `{"portee":"affaire","tri":"ecart_pct"}` classe par ampleur, sans % entre unités incompatibles. `vue` garde les filtres. Par défaut, la revue garde le lot et exclut les décisions prises. Si `restants` > 0, passer seulement `{"curseur":"<suivant>"}`. Recommencer si expiré. Signaler toute couverture partielle.
3. Depuis le devis, passer la `ligne` de `filtrer_lignes_devis` à `ouvrir_metre_ligne`. Respecter les saisies. Si `nombrePlans` est présent, vérifier le premier onglet et la version du devis après changement de feuille.
4. `lister_preuves_poste` accepte le libellé complet hors filtre (`{"libelle":"Collecteur EF"}`, ajouter `section` si homonymes) ou `{"selection":true}` dans la fiche. En revue, utiliser le `poste` du filtre. Seules les contributions expliquent le mesuré brut.
5. `controlePrioritaire` cible le premier poste comparable (une longueur brute par feuille). Pour chaque `coteAVerifier`, passer `poste` et `preuve` à `ouvrir_preuve_ecart`.

## Contrôle sur plan ou scan

- Dans l’Atelier, `cadrer_zone_plan` prend `cadrage.repere`, `x` et `y` en % de la feuille depuis le haut gauche, `zoom` de 1 à 12. Lire la cote et l’unité du même tronçon sur le dessin. Signaler tout doute. Ne rien déduire du zoom, de l’échelle graphique, du métré ou de la DPGF.
- Relire `controleCote` dans le contexte. `comparer_cote_plan` avec `{"controle":"<référence>","cote":1400,"unite":"cm"}` donne +2 m pour 12 m bruts. Comparaison temporaire hors liaisons verticales et quantités retenues. Voir **Poste sélectionné → Comparer la cote du plan**.
- « Entoure les toilettes » utilise `commander_plan_metre` avec `{"repere":"<commandePlan>","geste":"entourer","texte":"WC"}` sur la feuille visible. Demander quelle `occurrence` si nécessaire. Sur scan sans texte, viser un point vérifié en % (`x`, `y`). La voix peut agrandir, ajuster ou effacer l’aperçu. Seul **Enregistrer la forme** conserve le repère, sans comptage.
- **Pointer dans ChatGPT** crée un aperçu. Vérifier feuille, position, forme et taille. **Gomme** (G ou « Active la gomme ») exige un clic sur le contour ou le nom et confirmation. La voix seule ne supprime rien. **Rétablir** annule. Échap ou « Quitte la gomme » pour sortir. Voir [Accès IA](chatgpt-local.md).

**Classer sans IA** appelle `lire_classement_feuilles` sans argument. Vérifier les 60 feuilles visibles au plus, les lots et les cases inchangées.

Passer `reponse` et `revision` à `lire_bilan_comptage`. Distinguer détections, retraits et retenus. Inconnu vaut `null`. Pour les preuves et bilans, reprendre les critères et passer `suivant` dans `debut`.

Rejouer [Atelier](../../e2e/army/takeoff/atelier-sdk.e2e.ts) et [comptage](../../e2e/army/takeoff/symbol-search.e2e.ts) avec `E2E_ARMY_NATIVE_WEBMCP=1 E2E_ARMY_ATELIER_SDK=1`.
